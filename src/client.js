// dsh-quote-ask client 半：在 AI 正式回复里选中文字 → 点选区旁的小图标写一句追问 → 随主消息一起发出。
//
// 极简形态：
//   ① 选中文字 → 选区旁边只出一个小图标按钮。不抢焦点、不碰选区 —— 原生的 Ctrl+C / 右键复制照常可用。
//      只有点了图标，才进入第 ② 步。
//   ② 小图标变成一行输入框 + 一个按钮。回车加入、Esc 回到小图标（并把原生选区恢复出来）。
//      不显示原文、不放标签、不放快捷键说明 —— 弹窗出现的位置本身就是"在问这一段"的标记。
//   ③ 待发送区（输入框上方）折叠成一行：最新那条追问的文本 + 一个数字（共几条）。
//      点开才列出全部，可逐条删。
//   ④ 发送时才拼进消息，格式是 Markdown（只有「引用N：」那行带 `>`，dsh 会把它渲染成引用标签）：
//         > 引用1：
//         ```
//         选中的原文
//         ```
//         追问：xxx
//   消息里就是普通 Markdown，由宿主自己渲染（标签行是引用样式，原文是代码块）——本插件**不覆盖**
//   conversation.chat.node，用户的普通消息完全走 dsh 原生渲染，没有回归面。
//
// ModuleLoader bundle 格式（与 dsh 自己的 client 包同格式），免构建。
//
// 两个刻意的设计选择：
//   1. 会话 id 不取 ctx.sessions.list.current（dsh 0.1.6-alpha.2 删了它，
//      依赖该字段的方案会随之失效）——这里由 dock 的 props.sessionId 提供。
//   2. composer 处于 queue/steer（agent 正在跑）时不注入，引用留在待发送区而不是静默丢掉。
window.__ModuleLoader__.load({
  id: "dsh-quote-ask",
  factory: function (require) {
    var module = { exports: {} };
    var exports = module.exports;

    var React = require("react");
    var h = React.createElement;
    var useEffect = React.useEffect;
    var useState = React.useState;
    var useSyncExternalStore = React.useSyncExternalStore;

    // ---- 常量 ------------------------------------------------------------------

    var PLUGIN = "dsh-quote-ask";
    // 插件版本：必须与 package.json 的 version 一致（冒烟测试会断言）。
    var PLUGIN_VERSION = "0.1.0";
    var FENCE = "```";
    // 草稿哨兵：宿主在草稿 trim 为空时会把发送按钮置灰；只有引用、没打字时靠它让发送可用。
    // U+2063 不是 JS 的 WhiteSpace，trim() 去不掉它，发送前再剥掉。
    var SENTINEL = "\u2063";
    var MAX_ITEMS = 20;
    var MAX_QUOTED = 4000;
    var MAX_ASK = 2000;
    var POPUP_ID = PLUGIN + "-popup";
    var TRIGGER_ID = POPUP_ID + "-trigger";
    // dsh 0.1.5 系主发送按钮里的上箭头图标 path 前缀（stop 按钮是 rect，命令/附件是别的图标）。
    // 点发送按钮走 keyboard.submit、不经过 inputActions.submit 包装，所以靠它在 click 捕获阶段认出发送按钮。
    var SEND_ARROW_D = "M8.3125 0.980183";
    var STYLE_ID = PLUGIN + "-style";

    function isZh() {
      try {
        return String(document.documentElement.lang || "").toLowerCase().indexOf("zh") === 0;
      } catch (e) {
        return true;
      }
    }

    function t(zh, en) {
      return isZh() ? zh : en;
    }

    function stripSentinel(s) {
      return String(s == null ? "" : s).split(SENTINEL).join("");
    }

    function withSentinel(s) {
      return String(s == null ? "" : s) + SENTINEL;
    }

    function clampText(s, max) {
      var v = String(s == null ? "" : s).trim();
      return v.length > max ? v.slice(0, max) : v;
    }

    function trimBlankLines(s) {
      return String(s == null ? "" : s)
        .replace(/\r\n?/g, "\n")
        .replace(/^\n+/, "")
        .replace(/\n+$/, "");
    }

    // ---- 消息格式（纯函数，便于单测）---------------------------------------------

    // 一条 = 「> 引用N：」+ 代码块原文 +（有追问时）「追问：xxx」
    // 只有「引用N：」这一行带 `>`：dsh 把以 `>` 开头的连续行识别成一个引用，在消息里渲染成
    // **压缩的引用卡片**（长文本省略、要悬停才看得到全文）。所以只让标签行进卡片当"这一段的标题"，
    // 原文和追问留在卡片外面，完整显示 —— 原文必须一眼看得全。
    // 原文仍用代码块关起来（原文里本来就有 ``` 时退化成 ```` 围栏），
    // 免得原文自带的 Markdown 被当成格式解析、也免得把代码块截断。
    var QUOTE_MARK = "> ";

    function composeItem(it, index) {
      var quoted = trimBlankLines(it.quoted);
      var fence = quoted.indexOf(FENCE) >= 0 ? FENCE + FENCE : FENCE;
      var lines = [QUOTE_MARK + t("引用", "Quote ") + (index + 1) + t("：", ": "), fence]
        .concat(quoted.split("\n"))
        .concat([fence]);
      var ask = String(it.ask == null ? "" : it.ask).trim();
      if (ask) lines.push(t("追问：", "Follow-up: ") + ask.replace(/\r\n?/g, "\n"));
      return lines.join("\n");
    }

    // 把待发送的条目拼成块 + 正文。块永远在最前面，正文原样跟在后头。
    //
    // 两条之间的分隔用一个"带一个空格的空行"（"\n \n"）：dsh 渲染已发送消息时，
    // 引用规则会把引用紧前面那处 "\n\n" 替换成单个空格（引用是行内卡片，宿主不想让它
    // 在空行后掉一段），于是两条引用连着写时，上一句追问会和「引用2：」挤在同一行。
    // 这里让那两格变成"空格 + 换行"，规则不认，空行就原样保留 —— 渲染出来是一条真正的空行。
    // （万一以后 dsh 取消了这个替换，"\n \n" 本身也还是一个空行，不会更差。）
    var ITEM_SEPARATOR = "\n \n";

    function compose(draft, items) {
      var raw = draft == null ? "" : draft;
      if (!items || items.length === 0) return raw;
      var block = items
        .map(function (it, i) {
          return composeItem(it, i);
        })
        .join(ITEM_SEPARATOR);
      var body = stripSentinel(raw).replace(/\s+$/, "");
      return body ? block + "\n\n" + body : block;
    }

    // 列表里每条的展示文案：优先显示追问，没写追问就退回原文摘要
    function summaryOf(it) {
      var ask = String(it.ask == null ? "" : it.ask).trim();
      return ask || trimBlankLines(it.quoted).replace(/\n+/g, " ");
    }

    // ---- per-session 待发送列表 --------------------------------------------------

    var store = (function () {
      var state = { bySession: {} };
      var subs = new Set();

      function emit() {
        subs.forEach(function (fn) {
          fn();
        });
      }

      function write(sid, next) {
        var bySession = Object.assign({}, state.bySession);
        if (next && next.length) bySession[sid] = next;
        else delete bySession[sid];
        state = { bySession: bySession };
        emit();
      }

      return {
        subscribe: function (fn) {
          subs.add(fn);
          return function () {
            subs.delete(fn);
          };
        },
        getSnapshot: function () {
          return state;
        },
        items: function (sid) {
          return state.bySession[sid] || [];
        },
        add: function (sid, quoted, ask) {
          var list = (state.bySession[sid] || []).slice();
          if (list.length >= MAX_ITEMS) return false;
          list.push({
            id:
              (globalThis.crypto && globalThis.crypto.randomUUID && globalThis.crypto.randomUUID()) ||
              Date.now() + "-" + Math.random(),
            quoted: clampText(quoted, MAX_QUOTED),
            ask: clampText(ask, MAX_ASK),
          });
          write(sid, list);
          return true;
        },
        remove: function (sid, id) {
          write(
            sid,
            (state.bySession[sid] || []).filter(function (it) {
              return it.id !== id;
            })
          );
        },
        update: function (sid, id, ask) {
          var found = false;
          var list = (state.bySession[sid] || []).map(function (it) {
            if (it.id !== id) return it;
            found = true;
            return { id: it.id, quoted: it.quoted, ask: clampText(ask, MAX_ASK) };
          });
          if (!found) return false;
          write(sid, list);
          return true;
        },
        clear: function (sid) {
          write(sid, []);
        },
      };
    })();

    // ---- 检查更新：SemVer / Gitee API / 缓存 / 偏好 / store ------------------------
    //
    // 无界面核心逻辑：版本解析与比较、Gitee releases + tags 双源挑选、localStorage 缓存、
    // 自动检查偏好（autoCheckPrefs）与状态 store（updateStore）。
    // 所有网络与存储访问都包在 try/catch 或 Promise 拒绝里，绝不抛出到调用方。

    var UPDATE_REPO = "xplugins/dsh-quote-ask";
    var UPDATE_WEB_BASE = "https://gitee.com/" + UPDATE_REPO;
    var UPDATE_RELEASES_URL = "https://gitee.com/api/v5/repos/" + UPDATE_REPO + "/releases?per_page=100";
    var UPDATE_TAGS_URL = "https://gitee.com/api/v5/repos/" + UPDATE_REPO + "/tags?per_page=100";
    var UPDATE_CACHE_KEY = "dsh-quote-ask:update-check:v1";
    var UPDATE_AUTO_KEY = "dsh-quote-ask:auto-check:v1";
    var UPDATE_TIMEOUT = 10000;

    // tag 形如 v0.2.0 / 0.2.0 / v1.0.0-beta.1（忽略 +build）；非法返回 null。
    function parseVersion(text) {
      if (typeof text !== "string") return null;
      var s = text.trim();
      if (!s) return null;
      if (s.charAt(0) === "v" || s.charAt(0) === "V") s = s.slice(1);
      var plus = s.indexOf("+");
      if (plus >= 0) s = s.slice(0, plus);
      var dash = s.indexOf("-");
      var core = dash >= 0 ? s.slice(0, dash) : s;
      var pre = dash >= 0 ? s.slice(dash + 1) : "";
      var m = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(core);
      if (!m) return null;
      if (dash >= 0) {
        if (!/^[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*$/.test(pre)) return null;
        var ids = pre.split(".");
        for (var i = 0; i < ids.length; i++) {
          // SemVer：纯数字的预发布标识符不得有前导零
          if (/^\d+$/.test(ids[i]) && ids[i].length > 1 && ids[i].charAt(0) === "0") return null;
        }
      }
      return { major: +m[1], minor: +m[2], patch: +m[3], pre: pre };
    }

    function formatVersion(v) {
      return v.major + "." + v.minor + "." + v.patch + (v.pre ? "-" + v.pre : "");
    }

    function toParsedVersion(v) {
      if (v && typeof v === "object" && typeof v.major === "number") return v;
      return parseVersion(v);
    }

    function comparePre(a, b) {
      var pa = a ? String(a).split(".") : [];
      var pb = b ? String(b).split(".") : [];
      if (pa.length === 0 && pb.length === 0) return 0;
      if (pa.length === 0) return 1; // 无预发布 > 有预发布
      if (pb.length === 0) return -1;
      var n = Math.min(pa.length, pb.length);
      for (var i = 0; i < n; i++) {
        var x = pa[i];
        var y = pb[i];
        if (x === y) continue;
        var xn = /^\d+$/.test(x);
        var yn = /^\d+$/.test(y);
        if (xn && yn) {
          var xs = x.replace(/^0+(?=\d)/, "");
          var ys = y.replace(/^0+(?=\d)/, "");
          if (xs.length !== ys.length) return xs.length < ys.length ? -1 : 1;
          if (xs !== ys) return xs < ys ? -1 : 1;
          continue;
        }
        if (xn !== yn) return xn ? -1 : 1; // 数字标识符 < 字母数字标识符
        return x < y ? -1 : 1;
      }
      if (pa.length === pb.length) return 0;
      return pa.length < pb.length ? -1 : 1;
    }

    // SemVer 优先级比较；入参可为字符串或 parseVersion 的结果。无效入参返回 0。
    function compareVersions(a, b) {
      var pa = toParsedVersion(a);
      var pb = toParsedVersion(b);
      if (!pa || !pb) return 0;
      if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
      if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
      if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;
      return comparePre(pa.pre || "", pb.pre || "");
    }

    function currentParsed(currentVersion) {
      return parseVersion(
        currentVersion === undefined || currentVersion === null || currentVersion === ""
          ? PLUGIN_VERSION
          : currentVersion
      );
    }

    // 从 Gitee releases 数组里挑出 semver 最高的可用项（跳过 prerelease 标记、非法 tag，
    // 以及本地为正式版时的预发布 tag）。
    function pickLatestRelease(releases, currentVersion) {
      if (!Array.isArray(releases)) return null;
      var cur = currentParsed(currentVersion);
      if (!cur) return null;
      var best = null;
      var bestVer = null;
      for (var i = 0; i < releases.length; i++) {
        var r = releases[i];
        if (!r || typeof r !== "object") continue;
        if (r.prerelease === true) continue;
        var tag = typeof r.tag_name === "string" ? r.tag_name : "";
        var ver = parseVersion(tag);
        if (!ver) continue;
        if (cur.pre === "" && ver.pre !== "") continue;
        if (best && compareVersions(ver, bestVer) <= 0) continue;
        best = {
          version: formatVersion(ver),
          tag: tag,
          name: typeof r.name === "string" ? r.name : "",
          url: UPDATE_WEB_BASE + "/releases/tag/" + tag,
        };
        bestVer = ver;
      }
      return best;
    }

    // 从 Gitee tags 数组里挑出 semver 最高的可用项；过滤规则与 releases 一致。
    function pickLatestTag(tags, currentVersion) {
      if (!Array.isArray(tags)) return null;
      var cur = currentParsed(currentVersion);
      if (!cur) return null;
      var best = null;
      var bestVer = null;
      for (var i = 0; i < tags.length; i++) {
        var item = tags[i];
        if (!item || typeof item !== "object") continue;
        var tag = typeof item.name === "string" ? item.name : "";
        var ver = parseVersion(tag);
        if (!ver) continue;
        if (cur.pre === "" && ver.pre !== "") continue;
        if (best && compareVersions(ver, bestVer) <= 0) continue;
        best = {
          version: formatVersion(ver),
          tag: tag,
          name: "",
          url: UPDATE_WEB_BASE + "/tree/" + tag,
        };
        bestVer = ver;
      }
      return best;
    }

    function browserFetch() {
      try {
        if (typeof window !== "undefined" && window && typeof window.fetch === "function") {
          return function (url, init) {
            return window.fetch(url, init);
          };
        }
      } catch (e) {
        /* ignore */
      }
      return null;
    }

    function makeNow(now) {
      if (typeof now === "function") {
        return function () {
          try {
            return now();
          } catch (e) {
            return Date.now();
          }
        };
      }
      if (typeof now === "number" && isFinite(now)) {
        return function () {
          return now;
        };
      }
      return function () {
        return Date.now();
      };
    }

    function shortError(err) {
      var msg = "";
      try {
        if (err && typeof err === "object" && typeof err.message === "string") msg = err.message;
        else msg = String(err == null ? "" : err);
      } catch (e) {
        msg = "";
      }
      msg = msg.replace(/\s+/g, " ").trim();
      if (!msg) msg = "unknown";
      return msg.length > 120 ? msg.slice(0, 120) : msg;
    }

    function fetchJson(fetchImpl, url) {
      return new Promise(function (resolve, reject) {
        var done = false;
        var timer = 0;
        var controller = null;
        try {
          if (typeof AbortController === "function") controller = new AbortController();
        } catch (e) {
          controller = null;
        }
        function finish(fn, val) {
          if (done) return;
          done = true;
          if (timer) {
            clearTimeout(timer);
            timer = 0;
          }
          fn(val);
        }
        if (controller) {
          try {
            timer = setTimeout(function () {
              try {
                controller.abort();
              } catch (e) {
                /* ignore */
              }
              finish(reject, new Error("timeout"));
            }, UPDATE_TIMEOUT);
          } catch (e) {
            timer = 0;
          }
        }
        var init = { headers: { accept: "application/json" } };
        if (controller) init.signal = controller.signal;
        var pending;
        try {
          pending = Promise.resolve(fetchImpl(url, init));
        } catch (e) {
          finish(reject, e == null ? new Error("network") : e);
          return;
        }
        pending.then(
          function (res) {
            if (!res || typeof res !== "object") {
              finish(reject, new Error("network"));
              return;
            }
            var ok =
              typeof res.ok === "boolean"
                ? res.ok
                : typeof res.status === "number"
                  ? res.status >= 200 && res.status < 300
                  : true;
            if (!ok) {
              finish(reject, new Error("http " + (res.status != null ? res.status : "error")));
              return;
            }
            var json;
            try {
              if (typeof res.json !== "function") throw new Error("no json");
              json = res.json();
            } catch (e) {
              finish(reject, new Error("invalid json"));
              return;
            }
            Promise.resolve(json).then(
              function (data) {
                if (!Array.isArray(data)) {
                  finish(reject, new Error("invalid json"));
                  return;
                }
                finish(resolve, data);
              },
              function () {
                finish(reject, new Error("invalid json"));
              }
            );
          },
          function (err) {
            finish(reject, err == null ? new Error("network") : err);
          }
        );
      });
    }

    // 查一次更新：releases 与 tags 并行请求，各取最高候选，版本更高的胜出；
    // 版本相等时优先 release 候选（带 releaseName 与 /releases/tag/ url）。
    // 单个源失败时若另一源有候选则降级采用；两源都失败、或失败且另一源无候选 → error。
    // 绝不 reject。
    // 成功：{ status: "update-available" | "up-to-date" | "no-release", current,
    //         latestVersion, latestTag, releaseName, url, checkedAt }
    // 失败：{ status: "error", current, error, checkedAt }
    function checkForUpdate(opts) {
      opts = opts || {};
      var current =
        typeof opts.current === "string" && opts.current ? opts.current : PLUGIN_VERSION;
      var nowFn = makeNow(opts.now);
      function fail(reason) {
        return { status: "error", current: current, error: reason, checkedAt: nowFn() };
      }
      var cur = parseVersion(current);
      if (!cur) return Promise.resolve(fail("invalid current"));
      var fetchImpl = typeof opts.fetchImpl === "function" ? opts.fetchImpl : browserFetch();
      if (!fetchImpl) return Promise.resolve(fail("unavailable"));
      function fromReleases(releases) {
        return { ok: true, picked: pickLatestRelease(releases, current) };
      }
      function fromTags(tags) {
        return { ok: true, picked: pickLatestTag(tags, current) };
      }
      function failed(err) {
        return { ok: false, picked: null, error: err == null ? new Error("network") : err };
      }
      return Promise.all([
        fetchJson(fetchImpl, UPDATE_RELEASES_URL).then(fromReleases, failed),
        fetchJson(fetchImpl, UPDATE_TAGS_URL).then(fromTags, failed),
      ]).then(function (sources) {
        var rel = sources[0];
        var tag = sources[1];
        var relPick = rel.ok ? rel.picked : null;
        var tagPick = tag.ok ? tag.picked : null;
        var picked = null;
        if (relPick && tagPick) {
          // 版本相等时优先 release 候选（d >= 0 取 relPick）
          picked = compareVersions(relPick.version, tagPick.version) < 0 ? tagPick : relPick;
        } else {
          picked = relPick || tagPick;
        }
        if (!picked) {
          if (!rel.ok && !tag.ok) return fail(shortError(rel.error || tag.error));
          if (!rel.ok) return fail(shortError(rel.error));
          if (!tag.ok) return fail(shortError(tag.error));
          return {
            status: "no-release",
            current: current,
            latestVersion: null,
            latestTag: null,
            releaseName: null,
            url: null,
            checkedAt: nowFn(),
          };
        }
        var latest = parseVersion(picked.version);
        var newer = latest ? compareVersions(latest, cur) > 0 : false;
        return {
          status: newer ? "update-available" : "up-to-date",
          current: current,
          latestVersion: picked.version,
          latestTag: picked.tag,
          releaseName: picked.name,
          url: picked.url,
          checkedAt: nowFn(),
        };
      });
    }

    function getLocalStorage() {
      try {
        if (typeof window === "undefined" || !window) return null;
        var ls = window.localStorage;
        if (!ls || typeof ls.getItem !== "function") return null;
        return ls;
      } catch (e) {
        return null;
      }
    }

    function isSuccessStatus(status) {
      return status === "update-available" || status === "up-to-date" || status === "no-release";
    }

    // 两个时间戳是否落在同一个本地日历日（按本地时区的年月日比较，不看时分秒）。
    function sameLocalDay(aMs, bMs) {
      if (typeof aMs !== "number" || typeof bMs !== "number" || !isFinite(aMs) || !isFinite(bMs)) {
        return false;
      }
      var a = new Date(aMs);
      var b = new Date(bMs);
      return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
    }

    // 读缓存：形状合法且是成功状态结果即可（不再按 24 小时 TTL 过期；
    // 是否「当天已查过」由 auto 用 sameLocalDay 判断）。损坏 / error 结果一律当没有。
    function readUpdateCache() {
      try {
        var ls = getLocalStorage();
        if (!ls) return null;
        var raw = ls.getItem(UPDATE_CACHE_KEY);
        if (!raw) return null;
        var data = JSON.parse(raw);
        if (!data || typeof data !== "object") return null;
        if (!isSuccessStatus(data.status)) return null;
        if (typeof data.checkedAt !== "number" || !isFinite(data.checkedAt)) return null;
        if (typeof data.current !== "string") return null;
        return data;
      } catch (e) {
        return null;
      }
    }

    // 只写成功结果；局部存储缺失 / 抛错（隐私模式、配额满）都静默跳过。
    function writeUpdateCache(result) {
      try {
        if (!result || !isSuccessStatus(result.status)) return false;
        var ls = getLocalStorage();
        if (!ls || typeof ls.setItem !== "function") return false;
        ls.setItem(UPDATE_CACHE_KEY, JSON.stringify(result));
        return true;
      } catch (e) {
        return false;
      }
    }

    // ---- 自动检查更新偏好（自动检查 = 每天首次打开时查一次）--------------------------
    //
    // 存储约定：dsh-quote-ask:auto-check:v1 只有明确是 "off" 才算关闭；
    // 缺失 / 其它值 / 损坏 / 存储不可用一律默认开启。

    function readAutoCheckEnabled() {
      try {
        var ls = getLocalStorage();
        if (!ls) return true;
        return ls.getItem(UPDATE_AUTO_KEY) !== "off";
      } catch (e) {
        return true;
      }
    }

    // 快照：{ enabled: boolean }，无变化时保持同一对象引用，供 useSyncExternalStore 直接用。
    var autoCheckPrefs = (function () {
      var snapshot = null;
      var subs = new Set();

      function emit() {
        subs.forEach(function (fn) {
          fn();
        });
      }

      function ensure() {
        if (!snapshot) snapshot = { enabled: readAutoCheckEnabled() };
        return snapshot;
      }

      function publish(enabled) {
        var cur = ensure();
        if (cur.enabled === enabled) return cur; // 值没变：不换引用、不通知
        snapshot = { enabled: enabled };
        emit();
        return snapshot;
      }

      return {
        subscribe: function (fn) {
          subs.add(fn);
          return function () {
            subs.delete(fn);
          };
        },
        getSnapshot: function () {
          return ensure();
        },
        // 持久化 + 更新快照 + 通知；开启时顺带触发一次 updateStore.auto(opts)
        // （当天已查过就用缓存，没查过才真的发请求）。关闭时不发请求。
        // 返回 auto 的 Promise（关闭时为 null），从不 reject。
        setEnabled: function (enabled, opts) {
          var next = !!enabled;
          try {
            var ls = getLocalStorage();
            if (ls && typeof ls.setItem === "function") {
              ls.setItem(UPDATE_AUTO_KEY, next ? "on" : "off");
            }
          } catch (e) {
            /* 存储不可用时只改内存偏好 */
          }
          try {
            publish(next);
          } catch (e) {
            /* ignore */
          }
          if (!next) return Promise.resolve(null);
          var pending = null;
          try {
            pending = updateStore.auto(opts);
          } catch (e) {
            pending = null;
          }
          return Promise.resolve(pending).catch(function () {
            return null;
          });
        },
        // 仅供测试：丢弃内存快照并重新从 localStorage 读取（清/留 key 由测试决定）。
        __resetForTest: function () {
          var before = snapshot;
          snapshot = { enabled: readAutoCheckEnabled() };
          if (!before || before.enabled !== snapshot.enabled) {
            try {
              emit();
            } catch (e) {
              /* ignore */
            }
          }
        },
      };
    })();

    // 检查更新状态：沿用 store 的 subscribe / getSnapshot，供 useSyncExternalStore 直接用。
    // 快照：{ phase: "idle" | "checking" | "done", result: null | <checkForUpdate 结果> }
    var updateStore = (function () {
      var snapshot = { phase: "idle", result: null };
      var subs = new Set();
      var seq = 0;

      function emit() {
        subs.forEach(function (fn) {
          fn();
        });
      }

      function setSnapshot(phase, result) {
        if (snapshot.phase === phase && snapshot.result === result) return;
        snapshot = { phase: phase, result: result };
        emit();
      }

      function resolveFetch(opts) {
        if (opts && typeof opts.fetchImpl === "function") return opts.fetchImpl;
        return browserFetch();
      }

      // force=true 是「强制检查」（refresh / 跨天或没缓存的 auto）；force=false 是「优先用缓存」。
      function run(force, opts) {
        opts = opts || {};
        var nowFn = makeNow(opts.now);
        var current =
          typeof opts.current === "string" && opts.current ? opts.current : PLUGIN_VERSION;
        if (!force) {
          var cached = readUpdateCache();
          if (cached) {
            seq++; // 让仍在途的旧请求作废
            setSnapshot("done", cached);
            return Promise.resolve(cached);
          }
        }
        var fetchImpl = resolveFetch(opts);
        // 自动检查在没有 fetch 可用时保持原状态（通常还是 idle）；刷新则照常走一遍并落到 error。
        if (!fetchImpl && !force) return Promise.resolve(null);
        var mySeq = ++seq;
        setSnapshot("checking", null);
        var pending;
        try {
          pending = checkForUpdate({ current: current, fetchImpl: fetchImpl, now: nowFn });
        } catch (e) {
          pending = Promise.resolve({
            status: "error",
            current: current,
            error: shortError(e),
            checkedAt: nowFn(),
          });
        }
        return Promise.resolve(pending)
          .catch(function (err) {
            return {
              status: "error",
              current: current,
              error: shortError(err),
              checkedAt: nowFn(),
            };
          })
          .then(function (result) {
            if (mySeq !== seq) return result; // 已被更新的检查取代：不发布、不写缓存
            if (result && result.status !== "error") writeUpdateCache(result);
            setSnapshot("done", result || null);
            return result;
          });
      }

      // 自动检查（auto）：受 autoCheckPrefs 控制，按「本地日历日」每天最多查一次。
      //   · 偏好关闭：不发请求；有合法缓存就发布 done + 缓存，否则保持现状（idle 不通知）。
      //   · 偏好开启：缓存是当天的 → 发布 done + 缓存，不发请求；
      //               否则强制检查（checking → done，走 run 的缓存写入与乱序保护）。
      //   · 拿不到 fetch 实现时不发请求：有合法缓存就先发布缓存，没有就保持现状。
      // 绝不抛异常。
      function auto(opts) {
        try {
          opts = opts || {};
          var now = makeNow(opts.now)();
          var enabled = true;
          try {
            enabled = autoCheckPrefs.getSnapshot().enabled !== false;
          } catch (e) {
            enabled = true;
          }
          var cached = readUpdateCache();
          if (!enabled) {
            if (cached) {
              seq++; // 让仍在途的旧请求作废
              setSnapshot("done", cached);
              return Promise.resolve(cached);
            }
            return Promise.resolve(null);
          }
          if (cached && sameLocalDay(cached.checkedAt, now)) {
            seq++;
            setSnapshot("done", cached);
            return Promise.resolve(cached);
          }
          var fetchImpl = resolveFetch(opts);
          if (!fetchImpl) {
            if (cached) {
              seq++;
              setSnapshot("done", cached);
              return Promise.resolve(cached);
            }
            return Promise.resolve(null);
          }
          return run(true, {
            current: opts.current,
            fetchImpl: fetchImpl,
            now: now,
          });
        } catch (e) {
          return Promise.resolve(null);
        }
      }

      return {
        subscribe: function (fn) {
          subs.add(fn);
          return function () {
            subs.delete(fn);
          };
        },
        getSnapshot: function () {
          return snapshot;
        },
        // 仅供测试：把快照拍回初始 idle 态。正常代码绝不调用；不动 seq 之外的任何状态，
        // 也不改变 run / refresh / auto 的语义（seq++ 让在途旧请求照样作废）。
        __resetForTest: function () {
          seq++;
          setSnapshot("idle", null);
        },
        auto: auto,
        refresh: function (opts) {
          try {
            return run(true, opts);
          } catch (e) {
            return Promise.resolve(null);
          }
        },
      };
    })();

    // 组件外的“最新值”快照：原生浮层和捕获阶段的键盘监听都要用它。
    var live = { sessionId: null, inputActions: null, draft: "", phase: "plain" };

    // 发送瞬间：把块拼进草稿并清空待发送列表。返回 true 表示“这次发送带上了引用”。
    function flushPending() {
      var actions = live.inputActions;
      if (!actions || typeof actions.setDraft !== "function") return false;
      var list = store.items(live.sessionId);
      if (list.length === 0) return false;
      // agent 正在跑（composer 处于 queue/steer）时宿主走的是另一条提交通道，注入会被丢掉，
      // 所以这里什么都不做：引用留在待发送区，等空闲的那次发送带上它。
      if (live.phase && live.phase !== "plain") {
        console.log("[quote-ask] skip flush: busy (" + live.phase + "), keep " + list.length + " item(s)");
        return false;
      }
      actions.setDraft(compose(live.draft, list));
      store.clear(live.sessionId);
      console.log("[quote-ask] flushed " + list.length + " quote(s) into outgoing message");
      return true;
    }

    // ---- 自绘图标（内联 SVG，跟随主题；不用 emoji）--------------------------------

    var ICON_QUOTE =
      '<path d="M3.5 3.2v9.6"/><path d="M6.4 5.4h6.1"/><path d="M6.4 8.4h6.1"/><path d="M6.4 11.4h3.4"/>';
    var ICON_ENTER = '<path d="M8 13.2V3.6"/><path d="M4.3 7.3L8 3.6l3.7 3.7"/>';
    var ICON_X = '<path d="M4.5 4.5l7 7"/><path d="M11.5 4.5l-7 7"/>';
    // 设置页「检查更新」按钮：单圈箭头（feather rotate-cw 均匀缩放到 16 格）
    var ICON_REFRESH = '<path d="M14.82 3.04v3.72h-3.72"/><path d="M13.26 9.86a5.58 5.58 0 1 1-1.31-5.8L14.82 6.76"/>';

    function icon(paths, size) {
      return h("svg", {
        className: "qa-ico",
        width: size || 16,
        height: size || 16,
        viewBox: "0 0 16 16",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.5,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": "true",
        dangerouslySetInnerHTML: { __html: paths },
      });
    }

    // ---- 选中文字 → 一行追问浮层（原生 DOM，跟着选区走）---------------------------

    // 只在 AI 正式输出里触发：消息节点带 data-chat-flow-kind=assistant-step，
    // 且不能落在思考块（data-variant=think）、输入框、可编辑区或插件自己的浮层里。
    function probeSelection() {
      var sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
      var text = String(sel.toString() || "").trim();
      if (!text) return null;
      var range = sel.getRangeAt(0);
      var node = range.commonAncestorContainer;
      var el = node && node.nodeType === 1 ? node : node && node.parentElement;
      if (!el || typeof el.closest !== "function") return null;
      var flow = el.closest("[data-chat-flow-kind]");
      if (!flow) return null;
      if (flow.getAttribute("data-chat-flow-kind") !== "assistant-step") return null;
      if (!el.closest("[data-conversation-scroll]")) return null;
      if (el.closest("#" + POPUP_ID + ", #" + TRIGGER_ID + ", input, textarea, [contenteditable='true']")) return null;
      var thinks = flow.querySelectorAll('[data-variant="think"]');
      for (var i = 0; i < thinks.length; i++) {
        if (range.intersectsNode && range.intersectsNode(thinks[i])) return null;
      }
      var rect = range.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) return null;
      return { text: clampText(text, MAX_QUOTED), rect: rect, rects: collectRects(range), range: range };
    }

    // 选区覆盖到的每一行文字的位置：用来自己画高亮。
    // 为什么不能靠浏览器原生高亮：浮层一出来就 auto-focus 输入框，浏览器随即把原选区收起来
    // （Chrome 实测 focused 后 getSelection() 变成 collapsed:true），用户就再也看不出选中了哪段。
    function collectRects(range) {
      var out = [];
      try {
        var list = range.getClientRects ? range.getClientRects() : [];
        for (var i = 0; i < list.length; i++) {
          var r = list[i];
          if (r && r.width > 0.5 && r.height > 0.5) {
            out.push({ left: r.left, top: r.top, width: r.width, height: r.height });
          }
        }
      } catch (e) {
        /* ignore */
      }
      if (out.length === 0) {
        var b = range.getBoundingClientRect();
        if (b && b.width > 0.5) out.push({ left: b.left, top: b.top, width: b.width, height: b.height });
      }
      return out;
    }

    function installSelectionWatch() {
      var style = document.createElement("style");
      style.id = POPUP_ID + "-style";
      style.textContent =
        "#" +
        POPUP_ID +
        "{position:fixed;z-index:2147483000;box-sizing:border-box;display:flex;align-items:center;gap:6px;" +
        "width:320px;padding:6px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:12px;" +
        "background:var(--dsw-alias-bg-layer-2,#fff);box-shadow:var(--dsw-elevation-panel,0 3px 8px rgba(0,0,0,.1));" +
        "color:var(--dsw-alias-label-primary,#1f1f1f);color-scheme:light}" +
        "body[data-ds-dark-theme] #" +
        POPUP_ID +
        "{color-scheme:dark}" +
        "#" +
        POPUP_ID +
        " input{flex:1;min-width:0;border:0;background:transparent;color:inherit;font-family:inherit;" +
        "font-size:14px;line-height:20px;padding:4px 6px;outline:none}" +
        "#" +
        POPUP_ID +
        " input::placeholder{color:var(--dsw-alias-label-tertiary,#8a8f98)}" +
        "#" +
        POPUP_ID +
        " button{flex:none;display:grid;place-items:center;width:28px;height:28px;border:0;border-radius:9px;" +
        "background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary,#0f1115));" +
        "color:var(--dsw-alias-label-primary-foreground,#fff);cursor:pointer;" +
        "transition:transform .12s ease,box-shadow .12s ease}" +
        // 悬停用实色反馈（放大一点 + 浮起来）：不能再靠 opacity 变淡，那会让底下的原文透上来
        "#" +
        POPUP_ID +
        " button:hover{transform:scale(1.06);box-shadow:var(--dsw-elevation-soft,0 4px 16px rgba(0,0,0,.18))}" +
        "#" +
        POPUP_ID +
        " svg{display:block;stroke:currentColor;fill:none;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}" +
        // 选中后先出的小图标：只是一个按钮，不抢焦点、不碰选区，原生的 Ctrl+C / 右键复制照常可用
        "#" +
        TRIGGER_ID +
        "{position:fixed;z-index:2147483000;box-sizing:border-box;display:grid;place-items:center;" +
        "width:30px;height:30px;padding:0;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:10px;" +
        "background:var(--dsw-alias-bg-layer-2,#fff);box-shadow:var(--dsw-elevation-panel,0 3px 8px rgba(0,0,0,.1));" +
        "color:var(--dsw-alias-label-secondary,#61666b);cursor:pointer;user-select:none;-webkit-user-select:none;" +
        "color-scheme:light;transition:background-color .12s ease,border-color .12s ease,color .12s ease,box-shadow .12s ease}" +
        "body[data-ds-dark-theme] #" +
        TRIGGER_ID +
        "{color-scheme:dark}" +
        // 悬停：底色换成**实色**悬停色（--qa-hover-solid），再让图标变主色、描边和阴影浮一层。
        // 不能用 --dsw-alias-interactive-bg-hover 那种半透明色 —— 这个按钮浮在正文上面，
        // 半透明底色会把底下的字映上来，看着很花。
        "#" +
        TRIGGER_ID +
        ":hover{color:var(--dsw-alias-label-primary,#1f1f1f);background:var(--qa-hover-solid,#f1f3f5);" +
        "border-color:var(--dsw-alias-border-l3,var(--dsw-alias-border-l2,rgba(0,0,0,.12)));" +
        "box-shadow:var(--dsw-elevation-soft,0 4px 16px rgba(0,0,0,.12))}" +
        "#" +
        TRIGGER_ID +
        " svg{display:block;stroke:currentColor;fill:none;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}" +
        // 自绘高亮层：只有点了小图标、输入框聚焦之后，浏览器才会把原选区收起来，
        "#" +
        POPUP_ID +
        "-hl{position:fixed;inset:0;z-index:2147482999;pointer-events:none}" +
        "#" +
        POPUP_ID +
        "-hl span{position:fixed;display:block;border-radius:3px;" +
        "background:var(--dsw-alias-link,#4176e6);opacity:.18}";
      document.head.appendChild(style);

      var popup = null;
      var trigger = null;
      var hl = null;
      var raf = 0;
      var anchorRect = null;
      // 打开时留下的那一份 Range。输入框聚焦后浏览器会把选区收掉（getSelection 变成 collapsed），
      // 之后"跟着谁走"就只能靠这份自己留着的 Range —— 它独立于 Selection，只要节点还在文档里就有效。
      var anchorRange = null;
      // 小图标阶段暂存的选中（文本 + 位置 + Range）：点图标打开输入框时用它，不再问浏览器要选区。
      var pending = null;
      // 鼠标左键是否正按着（划选拖拽中）：拖拽途中 selectionchange 会狂触发，这时不做任何事。
      var dragging = false;

      function clearHighlight() {
        if (hl) {
          hl.remove();
          hl = null;
        }
      }

      // 把选区的每一行画成一块半透明色块，跟着滚动走
      function paintHighlight(rects) {
        if (!rects || rects.length === 0) {
          clearHighlight();
          return;
        }
        if (!hl) {
          hl = document.createElement("div");
          hl.id = POPUP_ID + "-hl";
          hl.setAttribute("aria-hidden", "true");
          document.body.appendChild(hl);
        }
        hl.innerHTML = rects
          .map(function (r) {
            return (
              '<span style="left:' +
              r.left.toFixed(1) +
              "px;top:" +
              r.top.toFixed(1) +
              "px;width:" +
              r.width.toFixed(1) +
              "px;height:" +
              r.height.toFixed(1) +
              'px"></span>'
            );
          })
          .join("");
      }

      function clearTrigger() {
        if (trigger) {
          trigger.remove();
          trigger = null;
        }
      }

      function close() {
        if (popup) {
          popup.remove();
          popup = null;
        }
        clearTrigger();
        clearHighlight();
        anchorRect = null;
        anchorRange = null;
        pending = null;
      }

      function place() {
        if (!popup || !anchorRect) return;
        var w = popup.offsetWidth || 320;
        var hgt = popup.offsetHeight || 40;
        var left = Math.max(8, Math.min(anchorRect.left, window.innerWidth - w - 8));
        var below = anchorRect.bottom + 6;
        var top = below + hgt <= window.innerHeight - 8 ? below : Math.max(8, anchorRect.top - hgt - 6);
        popup.style.left = left + "px";
        popup.style.top = top + "px";
      }

      // 第一段：选中后只出一个小图标。刻意不 focus、不碰选区 —— 原生的 Ctrl+C / 右键复制照常可用。
      function placeTrigger() {
        if (!trigger || !anchorRect) return;
        var w = trigger.offsetWidth || 30;
        var hgt = trigger.offsetHeight || 30;
        var left = Math.max(8, Math.min(anchorRect.right - w, window.innerWidth - w - 8));
        var below = anchorRect.bottom + 6;
        var top = below + hgt <= window.innerHeight - 8 ? below : Math.max(8, anchorRect.top - hgt - 6);
        trigger.style.left = left + "px";
        trigger.style.top = top + "px";
      }

      function renderTrigger() {
        if (trigger || !pending) return;
        trigger = document.createElement("button");
        trigger.id = TRIGGER_ID;
        trigger.type = "button";
        trigger.className = "qa-trigger";
        trigger.title = t("追问这段（不影响选中，可直接复制）", "Ask about this (selection stays, copy still works)");
        trigger.setAttribute("aria-label", t("追问这段", "Ask about this"));
        trigger.innerHTML =
          '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">' + ICON_QUOTE + "</svg>";
        // mousedown 里 preventDefault：点图标时不让焦点离开文档、不收掉选区，
        // 这样 click 触发时存在浏览器里的还是用户原来的选中，右键菜单里的复制也不受影响。
        trigger.addEventListener("mousedown", function (ev) {
          ev.preventDefault();
        });
        trigger.addEventListener("click", function (ev) {
          ev.preventDefault();
          ev.stopPropagation();
          openInput();
        });
        document.body.appendChild(trigger);
      }

      function showTrigger(sel) {
        if (!live.sessionId) return; // dock 还没报告会话（首个会话渲染后立刻有值）
        if (popup) return; // 输入框开着时不降级回图标
        pending = sel;
        anchorRect = sel.rect;
        try {
          anchorRange = sel.range.cloneRange();
        } catch (e) {
          anchorRange = null;
        }
        renderTrigger();
        placeTrigger();
      }

      // 第二段：点了小图标才开输入框。用暂存的 pending（不再问浏览器要选区），
      // 这时 focus 收掉原生选区才是可接受的 —— 高亮层会顶上，且用户点图标这个动作本身就是"我要追问"。
      function openInput() {
        if (!pending || !live.sessionId) return;
        var sel = pending;
        clearTrigger();
        anchorRect = sel.rect;
        if (!anchorRange) {
          try {
            anchorRange = sel.range.cloneRange();
          } catch (e) {
            anchorRange = null;
          }
        }
        if (!anchorRange) return;
        popup = document.createElement("div");
        popup.id = POPUP_ID;

        var input = document.createElement("input");
        input.type = "text";
        input.className = "qa-popup-input";
        input.placeholder = t("针对这段追问，回车加入", "Ask about this — Enter to add");
        input.setAttribute("aria-label", t("针对这段的追问", "Follow-up"));

        var send = document.createElement("button");
        send.type = "button";
        send.className = "qa-popup-send";
        send.title = t("加入待发送（回车）", "Add (Enter)");
        send.setAttribute("aria-label", t("加入待发送", "Add"));
        send.innerHTML = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">' + ICON_ENTER + "</svg>";

        function submit() {
          if (!store.add(live.sessionId, sel.text, input.value)) return;
          try {
            console.log("[quote-ask] +1 quote stored (" + store.items(live.sessionId).length + " pending)");
          } catch (e) {
            /* ignore */
          }
          var s = window.getSelection();
          if (s && s.removeAllRanges) s.removeAllRanges();
          close();
        }

        input.addEventListener("keydown", function (ev) {
          if (ev.key === "Escape") {
            ev.stopPropagation();
            // Esc 回到小图标：把原生选区恢复出来（用户可能只是想先复制），图标还在原处。
            var back = sel;
            if (popup) {
              popup.remove();
              popup = null;
            }
            clearHighlight();
            try {
              if (input.blur) input.blur();
              var s = window.getSelection();
              if (s && anchorRange) {
                s.removeAllRanges();
                s.addRange(anchorRange.cloneRange());
              }
            } catch (e) {
              /* jsdom 的假 Range 加不回去就跳过，不影响图标重现 */
            }
            showTrigger(back);
            return;
          }
          if (ev.key === "Enter" && !ev.isComposing && !ev.shiftKey && !ev.ctrlKey && !ev.metaKey) {
            ev.preventDefault();
            ev.stopPropagation();
            submit();
          }
        });
        send.addEventListener("click", submit);

        popup.append(input, send);
        document.body.append(popup);
        place();
        paintHighlight(sel.rects);
        try {
          // 注意：focus 之后浏览器会把原选区收起来，所以高亮必须由上面那层自己画
          input.focus();
        } catch (e) {
          /* ignore */
        }
      }

      function schedule() {
        if (raf) return;
        raf = requestAnimationFrame(function () {
          raf = 0;
          if (dragging || popup) return; // 拖拽途中 / 输入框开着时都不碰
          var found = probeSelection();
          if (found) showTrigger(found);
          else {
            // 选区没了：只收小图标。输入框开着时不会走到这里（上面已 return），
            // 所以打字、滚动都不会误关。
            clearTrigger();
            pending = null;
            anchorRange = null;
            anchorRect = null;
          }
        });
      }

      // 滚动 / 改窗口大小：
      //   · 输入框开着：浮层和高亮跟着原文走，直到用户自己关掉它（点别处 / Esc / 提交）
      //     或原文从文档里消失（消息重渲染、切会话）。
      //   · 只有小图标：图标跟着选区走；原文滚出视口就先藏起图标（pending 留着，滚回来再现）。
      // 这里刻意不再问浏览器要选区：输入框聚焦后 getSelection 已经 collapsed，一问就"没了"，
      // 那会导致用户一滚动浮层就凭空消失。另外输入框里的文字超宽时 input 自己会滚动，
      // 那个 scroll 在 capture 阶段同样会流到这里（scroll 不冒泡，但捕获阶段照样经过祖先），
      // 也不能因此关掉浮层。
      function follow() {
        if (!anchorRange || (!popup && !pending)) return; // 没开着就不管，也别自己弹回来
        if (raf) return;
        raf = requestAnimationFrame(function () {
          raf = 0;
          if (!anchorRange || (!popup && !pending)) return;
          if (!document.contains(anchorRange.startContainer)) {
            close();
            return;
          }
          var rects = collectRects(anchorRange);
          if (rects.length === 0) {
            close();
            return;
          }
          var box = anchorRange.getBoundingClientRect();
          if (!box) {
            close();
            return;
          }
          // 原文完全滚出视口：输入框开着就整个收起（否则留下看不见却还聚焦的幽灵浮层）；
          // 只有小图标就先藏起图标，滚回来再现（pending 留着）。
          if (box.bottom < 0 || box.top > window.innerHeight) {
            if (popup) close();
            else clearTrigger();
            return;
          }
          anchorRect = box;
          if (popup) {
            place();
            paintHighlight(rects);
          } else if (pending) {
            pending.rect = box;
            pending.rects = rects;
            renderTrigger();
            placeTrigger();
          }
        });
      }

      function insideUI(target) {
        // 用 nodeType 判断而不是裸 `Node`：jsdom 里没有全局 Node（只有 dom.window.Node）
        if (!target || !target.nodeType) return false;
        return (
          (popup && popup.contains(target)) ||
          (trigger && trigger.contains(target)) ||
          (hl && hl.contains(target))
        );
      }

      function onPointerUp(ev) {
        dragging = false;
        if (insideUI(ev.target)) return;
        // 只响应左键松开：右键松开是原生菜单（复制）的流程，不碰。
        if (ev.button !== undefined && ev.button !== 0) return;
        schedule();
      }

      function onPointerDown(ev) {
        // 右键/中键按下（原生菜单、自动滚动）：不碰选区和小图标，让复制流程走完。
        if (ev.button !== undefined && ev.button !== 0) return;
        if (insideUI(ev.target)) return;
        dragging = true;
        close();
      }

      // 键盘划选（Shift+方向键）不经过 pointerup，靠 selectionchange 补上。
      // 输入框开着 / 拖拽途中不碰；右键菜单、Ctrl+C 都不改变选区所以不会误触发。
      function onSelectionChange() {
        if (dragging || popup) return;
        schedule();
      }

      function onScroll(ev) {
        if (insideUI(ev && ev.target)) return; // 输入框自己滚动，不能关浮层
        follow();
      }

      function onResize() {
        follow();
      }

      document.addEventListener("pointerup", onPointerUp);
      document.addEventListener("pointerdown", onPointerDown, true);
      document.addEventListener("selectionchange", onSelectionChange);
      window.addEventListener("scroll", onScroll, true);
      window.addEventListener("resize", onResize);

      return function () {
        if (raf) cancelAnimationFrame(raf);
        document.removeEventListener("pointerup", onPointerUp);
        document.removeEventListener("pointerdown", onPointerDown, true);
        document.removeEventListener("selectionchange", onSelectionChange);
        window.removeEventListener("scroll", onScroll, true);
        window.removeEventListener("resize", onResize);
        close();
        if (style.parentNode) style.parentNode.removeChild(style);
      };
    }

    // ---- 输入框上方：折叠一行 + 点开看全部 ----------------------------------------

    function Dock(props) {
      var snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
      var sid = props.sessionId || "";
      var items = snapshot.bySession[sid] || [];
      var useInput =
        props.useInput ||
        function () {
          return undefined;
        };
      var input =
        useInput(function (s) {
          return s;
        }) ||
        props.input ||
        {};
      var inputActions = props.inputActions;
      var draft = typeof input.draft === "string" ? input.draft : "";
      var phase = typeof input.phase === "string" ? input.phase : "plain";
      var expanded = useState(false);
      var open = expanded[0];
      var setOpen = expanded[1];
      // 正在改追问的那条（null = 没在改）。点追问文字进编辑，回车保存、Shift+回车换行、失焦保存，Esc 取消。
      // rows 是进编辑前量到的预览行数，编辑框初始就这么高。
      var editingState = useState(null);
      var editing = editingState[0];
      var setEditing = editingState[1];
      var editingId = editing ? editing.id : null;

      // 把最新值交给组件外的浮层与键盘监听
      live.sessionId = sid || live.sessionId;
      live.inputActions = inputActions || live.inputActions;
      live.draft = draft;
      live.phase = phase;

      // 只有引用、没打字时，给草稿加哨兵让发送按钮可用；清空后把哨兵摘掉。
      useEffect(
        function () {
          if (!inputActions || typeof inputActions.setDraft !== "function") return;
          if (typeof input.draft !== "string") return;
          if (phase && phase !== "plain") return;
          var has = input.draft.indexOf(SENTINEL) >= 0;
          if (items.length > 0 && input.draft.trim() === "" && !has) inputActions.setDraft(withSentinel(input.draft));
          else if (items.length === 0 && has) inputActions.setDraft(stripSentinel(input.draft));
        },
        [items.length, draft, phase, inputActions, input.draft]
      );

      // 发送注入（Dock 只负责其中一条，见下）：包装宿主给的 inputActions.submit。
      // 注意：composer 自己的回车/发送按钮走的是另一张脸 keyboard.submit（0.1.5 实测），
      // 不经过这里 —— 回车与按钮 clicks 由下面两个 document 捕获监听覆盖。这里只覆盖
      // 外部/编程式调用 actions.submit 的发送。
      useEffect(
        function () {
          if (!inputActions || typeof inputActions.submit !== "function") return;
          var original = inputActions.submit;
          var wrapped = function () {
            var args = arguments;
            if (flushPending()) {
              // setDraft 之后让 React 先把新草稿渲染出去，再走宿主原本的提交
              queueMicrotask(function () {
                original.apply(inputActions, args);
              });
              return;
            }
            return original.apply(inputActions, args);
          };
          inputActions.submit = wrapped;
          return function () {
            if (inputActions.submit === wrapped) inputActions.submit = original;
          };
        },
        [inputActions]
      );

      // 捕获阶段的 Enter：抢在 Lexical 之前注入（document 捕获先于编辑器自己的 keydown 处理，
      // setDraft 经 Lexical 同步提交，所以宿主随后读到的就是带块的新草稿）。
      // 旧代码按 TEXTAREA 判 —— 但真实 composer 是 Lexical 的 contenteditable div，
      // 那条分支在线上一次都没触发过（回车发送全部漏注，这就是"追问没带上"的根因之一）。
      // Ctrl/Meta+Enter 也是提交（accelerated），同样注入；Shift+Enter 是换行、Alt+Enter
      // 语义不明，一律跳过；IME 组合中（isComposing）跳过，那是候选字上屏不是发送。
      useEffect(
        function () {
          function onKeyDown(ev) {
            if (ev.key !== "Enter" || ev.shiftKey || ev.altKey || ev.isComposing || ev.repeat) return;
            var el = ev.target;
            if (!el || typeof el.closest !== "function") return;
            if (el.closest("#" + POPUP_ID + ", #" + TRIGGER_ID)) return;
            if (!el.closest("[data-composer-card]")) return;
            if (!el.closest('[data-lexical-editor="true"], [contenteditable="true"]')) return;
            flushPending();
          }
          document.addEventListener("keydown", onKeyDown, true);
          return function () {
            document.removeEventListener("keydown", onKeyDown, true);
          };
        },
        []
      );

      // 发送按钮 clicks：按钮的 onClick 直接调 keyboard.submit（同样不经过上面的包装），
      // 所以点发送也必须在这里先注入。判据是按钮里的上箭头图标 path（dsh 0.1.5 系实测，
      // stop 按钮是 rect、命令/附件是别的图标；busy 时 flushPending 自己会拒绝，所以误伤面很小）。
      // 万一将来 dsh 换了图标，这条静默失效（回车路径不受影响），不炸。
      useEffect(
        function () {
          function onClickCapture(ev) {
            if (ev.button !== undefined && ev.button !== 0) return;
            var el = ev.target;
            if (!el || typeof el.closest !== "function") return;
            if (el.closest("#" + POPUP_ID + ", #" + TRIGGER_ID)) return;
            var btn = el.closest("button");
            if (!btn || btn.disabled) return;
            if (!btn.closest("[data-composer-card]")) return;
            var mark = btn.querySelector("svg path[d]");
            if (!mark) return;
            if ((mark.getAttribute("d") || "").indexOf(SEND_ARROW_D) !== 0) return;
            flushPending();
          }
          document.addEventListener("click", onClickCapture, true);
          return function () {
            document.removeEventListener("click", onClickCapture, true);
          };
        },
        []
      );

      if (items.length === 0) return null;

      var latest = items[items.length - 1];
      var busy = phase && phase !== "plain";

      var rows = items.map(function (it, i) {
        var ask = String(it.ask || "").trim();
        var isEditing = editingId === it.id;
        // 进编辑前先量预览文字占了几行，编辑框初始就给几行（边框按一行算进去）。
        function beginEdit(ev) {
          var previewH = 0;
          var lineH = 18;
          try {
            var el = ev && ev.currentTarget;
            if (el && el.getBoundingClientRect) previewH = el.getBoundingClientRect().height || 0;
            var cs = window.getComputedStyle ? window.getComputedStyle(el) : null;
            var parsed = cs ? parseFloat(cs.lineHeight) : NaN;
            if (!isNaN(parsed) && parsed > 0) lineH = parsed;
          } catch (e) {
            /* 量不到就按 1 行 */
          }
          var n = Math.max(1, Math.round(previewH / lineH));
          setEditing({ id: it.id, rows: n });
        }
        // 内容变多时编辑框自己往高长（上限后内部滚），变少不缩——免得边打字边跳。
        function growEdit(ev) {
          try {
            var el = ev.target;
            el.style.height = "auto";
            el.style.height = Math.min(el.scrollHeight, 132) + "px";
          } catch (e) {
            /* jsdom 没有布局，直接跳过 */
          }
        }
        var askCell = isEditing
          ? h("textarea", {
              key: "edit",
              className: "qa-row-edit",
              defaultValue: String(it.ask || ""),
              rows: editing.rows,
              autoFocus: true,
              maxLength: 2000,
              "aria-label": t("修改追问（回车保存，Shift+回车换行）", "Edit question (Enter saves, Shift+Enter newline)"),
              ref: function (el) {
                if (!el) return;
                // 挂载后先按预览行数定高，再按实际内容补足（内容比预览高时顶到内容）。
                try {
                  var lineH = parseFloat((window.getComputedStyle(el) || {}).lineHeight) || 18;
                  el.style.height = "auto";
                  el.style.height =
                    Math.max(editing.rows * lineH, Math.min(el.scrollHeight, 132)) + "px";
                } catch (e) {
                  /* jsdom 没有布局，直接跳过 */
                }
                if (el.focus) {
                  try {
                    el.focus();
                    var v = el.value;
                    el.setSelectionRange(v.length, v.length);
                  } catch (e) {
                    /* ignore */
                  }
                }
              },
              onInput: growEdit,
              onKeyDown: function (ev) {
                if (ev.key === "Enter" && !ev.shiftKey && !ev.altKey && !ev.isComposing) {
                  store.update(sid, it.id, ev.target.value);
                  setEditing(null);
                } else if (ev.key === "Escape") {
                  setEditing(null);
                }
                ev.stopPropagation();
              },
              onBlur: function (ev) {
                store.update(sid, it.id, ev.target.value);
                setEditing(null);
              },
            })
          : h(
              "div",
              {
                className: "qa-row-ask",
                title: t("点击修改追问", "Click to edit"),
                onClick: beginEdit,
              },
              summaryOf(it)
            );
        return h(
          "div",
          { className: "qa-row", key: it.id, title: ask ? ask + "\n\n" + trimBlankLines(it.quoted) : it.quoted },
          h("span", { className: "qa-row-index" }, i + 1),
          h(
            "div",
            { className: "qa-row-body" },
            askCell,
            !isEditing && ask
              ? h("div", { className: "qa-row-quoted" }, trimBlankLines(it.quoted).replace(/\n+/g, " "))
              : null
          ),
          h(
            "button",
            {
              type: "button",
              className: "qa-row-remove",
              title: t("删除这一条", "Remove"),
              "aria-label": t("删除这一条", "Remove"),
              onClick: function () {
                if (editingId === it.id) setEditing(null);
                store.remove(sid, it.id);
              },
            },
            icon(ICON_X, 14)
          )
        );
      });

      return h(
        "div",
        { className: "qa-dock" },
        h(
          "div",
          { className: "qa-stack" },
          open
            ? h(
                "div",
                { className: "qa-list", role: "dialog" },
                rows,
                h(
                  "div",
                  { className: "qa-list-foot" },
                  h(
                    "button",
                    {
                      type: "button",
                      className: "qa-clear-all",
                      onClick: function () {
                        store.clear(sid);
                        setOpen(false);
                      },
                    },
                    t("全部清空", "Clear all")
                  )
                )
              )
            : null,
          h(
            "button",
            {
              type: "button",
              className: "qa-toggle",
              "data-open": open ? "true" : "false",
              title: busy
                ? t("会话运行中：引用会在空闲时随消息发出", "Session busy: quotes go out with the next idle send")
                : t("点开看全部 / 逐条删除；发送时随消息一起发给模型", "Click to see all; sent with your next message"),
              "aria-expanded": open ? "true" : "false",
              onClick: function () {
                setOpen(!open);
              },
            },
            icon(ICON_QUOTE, 15),
            h("span", { className: "qa-toggle-text" }, summaryOf(latest)),
            h("span", { className: "qa-count" }, items.length),
            h("span", { className: "qa-caret" }, open ? "\u25be" : "\u25b4")
          )
        )
      );
    }

    // ---- 设置页（dsh 设置面板的 settings.section）：版本 + 更新检查 -------------------
    //
    // 只读渲染 updateStore 的当前快照：auto() 已在 apply 启动时跑过（当天查过就用缓存，
    // 偏好开启时跨天才会自动查），挂载时绝不再发请求 —— 打开设置页永远不触发网络。
    // 「检查更新」按钮是唯一的手动入口（refresh 忽略偏好与缓存）。

    function formatClock(ts) {
      try {
        var d = new Date(ts);
        function p2(n) {
          return (n < 10 ? "0" : "") + n;
        }
        return p2(d.getHours()) + ":" + p2(d.getMinutes());
      } catch (e) {
        return "";
      }
    }

    // 共享的「自动检查更新」行：设置页与插件详情页复用同一份交互逻辑。
    // 只读渲染 autoCheckPrefs 快照；切换交给 setEnabled（内部已兜底不抛出，
    // 这里再包一层 try/catch + .catch，绝不让异常冒出组件）。
    function AutoCheckRow() {
      var prefs = useSyncExternalStore(autoCheckPrefs.subscribe, autoCheckPrefs.getSnapshot);
      var enabled = !!(prefs && prefs.enabled);

      function onToggle() {
        try {
          var p = autoCheckPrefs.setEnabled(!enabled);
          if (p && typeof p.catch === "function") p.catch(function () {});
        } catch (e) {
          /* setEnabled 内部已兜底，这里只是双保险 */
        }
      }

      return h(
        "div",
        { className: "qa-set-pref" },
        h(
          "div",
          { className: "qa-set-pref-text" },
          h("div", { className: "qa-set-pref-label" }, t("自动检查更新", "Automatically check for updates")),
          h(
            "div",
            { className: "qa-set-pref-desc" },
            t("每天首次打开时检查一次；关闭后只能手动检查", "Checks once a day on first open; when off, check manually.")
          )
        ),
        h(
          "button",
          {
            type: "button",
            role: "switch",
            className: "qa-set-switch",
            "aria-checked": enabled ? "true" : "false",
            "aria-label": t("自动检查更新", "Automatically check for updates"),
            onClick: onToggle,
          },
          h("span", { className: "qa-set-switch-track", "aria-hidden": "true" })
        )
      );
    }

    function SettingsSection() {
      var snapshot = useSyncExternalStore(updateStore.subscribe, updateStore.getSnapshot);
      var checking = snapshot.phase === "checking";
      var result = snapshot.result || null;
      // 展示态优先级：checking > result.status > idle（还没查过 / 环境没有 fetch）
      var state = checking ? "checking" : result && result.status ? result.status : "idle";

      function onCheck() {
        try {
          var p = updateStore.refresh();
          if (p && typeof p.catch === "function") p.catch(function () {});
        } catch (e) {
          /* refresh 内部已兜底不 reject，这里只是双保险 */
        }
      }

      // 状态正文（checking 之外都读最近一次 result）。单项 text 时不加 key，
      // 多项时经过 h.apply 摊平成独立的 children，同样不踩 React 的数组 key 警告。
      var text;
      if (state === "checking") {
        text = [t("正在检查更新…", "Checking for updates…")];
      } else if (state === "update-available") {
        var lv = result.latestVersion ? String(result.latestVersion) : "";
        text = [
          t("发现新版本 ", "New version available: "),
          lv ? h("strong", { className: "qa-set-new" }, "v" + lv) : null,
          typeof result.url === "string" && result.url
            ? h(
                "a",
                {
                  className: "qa-set-link",
                  href: result.url,
                  target: "_blank",
                  rel: "noopener noreferrer",
                  title: result.releaseName || undefined,
                },
                t("查看详情", "View details")
              )
            : null,
        ];
      } else if (state === "up-to-date") {
        text = [
          result.latestVersion
            ? t("已是最新版本（v" + result.latestVersion + "）", "Up to date (v" + result.latestVersion + ")")
            : t("已是最新版本", "Up to date"),
        ];
      } else if (state === "no-release") {
        text = [t("暂无发布版本", "No release published yet")];
      } else if (state === "error") {
        text = [
          t("检查更新失败：", "Update check failed: "),
          h("span", { className: "qa-set-err" }, String(result.error || "unknown")),
        ];
      } else {
        text = [t("尚未检查更新", "Not checked yet")];
      }

      var checkedAt =
        result && typeof result.checkedAt === "number" && isFinite(result.checkedAt)
          ? formatClock(result.checkedAt)
          : "";

      return h.apply(
        null,
        [
          "div",
          { className: "qa-set" },
          h(
            "div",
            { className: "qa-set-head" },
            h("div", { className: "qa-set-title" }, t("引用追问", "Quote Ask")),
            h(
              "span",
              { className: "qa-set-ver" },
              h("span", { className: "qa-set-ver-label" }, t("当前版本", "Version")),
              h("span", { className: "qa-set-ver-num" }, "v" + PLUGIN_VERSION)
            )
          ),
          h(
            "p",
            { className: "qa-set-desc" },
            t(
              "在 AI 的回复里选中文字，点小图标写追问；待发送的引用会随下一条消息一起发出。",
              "Select text in an AI reply, click the icon to write a follow-up; pending quotes go out with your next message."
            )
          ),
          h.apply(null, [
            "div",
            { className: "qa-set-card" },
            h.apply(null, [
              "div",
              { className: "qa-set-status", "data-qa-status": state, "aria-live": "polite" },
              h("span", { className: "qa-set-dot", "aria-hidden": "true" }),
              h.apply(null, ["div", { className: "qa-set-text" }].concat(text)),
            ]),
            h(
              "div",
              { className: "qa-set-foot" },
              checkedAt
                ? h("span", { className: "qa-set-time" }, t("上次检查 ", "Last checked ") + checkedAt)
                : null,
              h(
                "button",
                {
                  type: "button",
                  className: "qa-set-btn",
                  disabled: checking,
                  "aria-busy": checking ? "true" : undefined,
                  onClick: onCheck,
                },
                icon(ICON_REFRESH, 14),
                t("检查更新", "Check for updates")
              )
            ),
            // 自动检查偏好：放在同一张「更新」卡里，分隔线隔开。打开开关且当天没查过时，
            // 上面的状态行会自己变成「正在检查更新…」，不需要这里额外处理。
            h("div", { className: "qa-set-prefwrap" }, h(AutoCheckRow)),
          ]),
        ]
      );
    }

    // ---- 插件详情页的小节（插件管理器的 plugins.detail.section）-----------------------
    //
    // 只挂在 dsh-quote-ask 自己的 bundle 详情页上（其它插件 / 行 / item / 无 subject 一律
    // 返回 null）。内容只有共享的自动检查开关 + 一句去设置页的引导；
    // 「检查更新」按钮不在这里重复 —— 插件管理器自带「更新」区块管那个。

    function QuoteAskDetailSection(props) {
      var subject = props && props.subject;
      if (!subject || subject.kind !== "bundle") return null;
      var pkg = subject.pkg;
      if (!pkg || typeof pkg !== "object" || pkg.name !== PLUGIN) return null;

      return h(
        "section",
        { className: "qa-det" },
        h(
          "div",
          { className: "qa-det-head" },
          h("h4", { className: "qa-det-title" }, t("选项", "Options"))
        ),
        h(AutoCheckRow),
        h(
          "p",
          { className: "qa-det-hint" },
          t(
            "版本号与「检查更新」在 设置 →「引用追问」。",
            "Version and “Check for updates” live in Settings → “Quote Ask”."
          )
        )
      );
    }

    // ---- 样式（全部走 dsh 主题变量，深浅色各自成立）-------------------------------

    var CSS = [
      // 浮在正文上的控件（小图标、折叠条）悬停时一律用**实色**：
      // --dsw-alias-interactive-bg-hover 是半透明色，铺在这种浮层上会把底下的字映出来，看着很花；
      // --dsw-alias-interactive-bg-hover-solid 本身就是不透明色（浅色 #f1f3f5 / 深色 #353638）。
      ":root{--qa-hover-solid:var(--dsw-alias-interactive-bg-hover-solid,#f1f3f5)}",
      "body[data-ds-dark-theme]{--qa-hover-solid:var(--dsw-alias-interactive-bg-hover-solid,#353638)}",
      // dock 条目本身不占额外高度，折叠条贴着输入框上沿
      ".qa-dock{position:relative;box-sizing:border-box;",
      "width:min(calc(100% - 2 * var(--dsh-composer-side-clearance,16px)),var(--dsh-composer-card-max-width,760px));",
      "margin:0 auto;padding:0 2px 6px}",
      ".qa-stack{position:relative;display:inline-flex}",
      ".qa-toggle{display:inline-flex;align-items:center;gap:7px;max-width:min(560px,100%);padding:4px 9px;",
      "border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:999px;",
      "background:var(--dsw-alias-bg-layer-2,#fff);box-shadow:var(--dsw-elevation-soft,0 1px 4px rgba(0,0,0,.06));",
      "color:var(--dsw-alias-label-primary,#1f1f1f);cursor:pointer;outline:none;text-align:left;",
      "transition:background-color .12s ease;font-family:inherit;font-size:13px;line-height:18px}",
      ".qa-toggle:hover{background:var(--qa-hover-solid,#f1f3f5)}",
      ".qa-toggle-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
      ".qa-count{flex:none;display:grid;place-items:center;min-width:18px;height:18px;padding:0 5px;",
      "border-radius:999px;background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.08));",
      "color:var(--dsw-alias-label-secondary,#61666b);font-size:11px;font-weight:600}",
      ".qa-caret{flex:none;color:var(--dsw-alias-label-tertiary,#8a8f98);font-size:10px;line-height:10px}",
      ".qa-ico{display:block;flex:none}",
      ".qa-list{position:absolute;z-index:100;left:0;bottom:calc(100% + 6px);",
      "width:min(420px,calc(100vw - 40px));max-height:280px;overflow:auto;padding:4px;",
      "border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:12px;",
      "background:var(--dsw-alias-bg-layer-2,#fff);box-shadow:var(--dsw-elevation-panel,0 8px 24px rgba(0,0,0,.12))}",
      ".qa-row{display:grid;grid-template-columns:16px minmax(0,1fr) 24px;gap:4px;align-items:start;",
      "padding:7px 6px 7px 8px;border-radius:8px}",
      // 列表项都在不透明的面板里，半透明悬停色照常可用（底下的字透不上来）
      ".qa-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.04))}",
      ".qa-row-index{color:var(--dsw-alias-label-tertiary,#8a8f98);font-size:12px;line-height:18px}",
      ".qa-row-ask{color:var(--dsw-alias-label-primary,inherit);font-size:13px;line-height:18px;overflow-wrap:anywhere;cursor:text}",
      ".qa-row-quoted{margin-top:1px;color:var(--dsw-alias-label-tertiary,#8a8f98);font-size:12px;line-height:16px;",
      "overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
      ".qa-row-edit{box-sizing:border-box;width:100%;padding:3px 7px;margin:0;resize:none;overflow-y:auto;",
      "border:1px solid var(--dsw-alias-state-business-primary,#4d6bfe);border-radius:7px;background:transparent;",
      "color:var(--dsw-alias-label-primary,inherit);font-family:inherit;font-size:13px;line-height:18px;outline:none}",
      ".qa-row-remove{display:grid;place-items:center;width:24px;height:24px;border:0;border-radius:50%;",
      "background:transparent;color:var(--dsw-alias-label-tertiary,#8a8f98);cursor:pointer;align-self:start}",
      ".qa-row-remove:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.06));",
      "color:var(--dsw-alias-label-primary,inherit)}",
      ".qa-list-foot{display:flex;justify-content:flex-end;padding:2px 4px 2px}",
      ".qa-clear-all{border:0;border-radius:7px;background:transparent;padding:4px 8px;cursor:pointer;",
      "color:var(--dsw-alias-label-secondary,#61666b);font-family:inherit;font-size:12px}",
      ".qa-clear-all:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.06))}",
      // ---- 设置页（settings.section）：版本 + 更新检查。窄容器可折行，颜色全走主题变量 ----
      ".qa-set{list-style:none;color:var(--dsw-alias-label-primary,#1f1f1f);font-size:13px;line-height:20px}",
      ".qa-set-head{display:flex;align-items:center;justify-content:space-between;gap:8px 12px;flex-wrap:wrap}",
      ".qa-set-title{font-weight:600;font-size:14px;line-height:20px}",
      ".qa-set-ver{flex:none;display:inline-flex;align-items:center;gap:6px;padding:2px 9px;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.1));border-radius:999px;background:var(--dsw-alias-bg-layer-1,rgba(0,0,0,.03))}",
      ".qa-set-ver-label{color:var(--dsw-alias-label-tertiary,#8a8f98);font-size:12px;line-height:18px}",
      ".qa-set-ver-num{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:18px}",
      ".qa-set-desc{margin:6px 0 0;color:var(--dsw-alias-label-tertiary,#8a8f98);font-size:12px;line-height:18px;overflow-wrap:anywhere}",
      ".qa-set-card{margin-top:10px;padding:11px 12px;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.1));border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-layer-1,rgba(0,0,0,.03))}",
      ".qa-set-status{display:flex;align-items:flex-start;gap:8px;min-width:0}",
      ".qa-set-dot{flex:none;width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-label-tertiary,#8a8f98);margin-top:6px}",
      ".qa-set-status[data-qa-status=checking] .qa-set-dot{background:var(--dsw-alias-state-business-primary,#4d6bfe);animation:qa-pulse 1.1s ease-in-out infinite}",
      ".qa-set-status[data-qa-status=update-available] .qa-set-dot{background:var(--dsw-alias-state-success-primary,#3d7a4e)}",
      ".qa-set-status[data-qa-status=up-to-date] .qa-set-dot{background:var(--dsw-alias-state-success-primary,#3d7a4e)}",
      ".qa-set-status[data-qa-status=error] .qa-set-dot{background:var(--dsw-alias-state-error-primary,#8a4f45)}",
      // checking 的克制加载态：只让状态点缓缓呼吸，文字与布局都不动
      "@keyframes qa-pulse{0%,100%{opacity:1}50%{opacity:.35}}",
      ".qa-set-text{min-width:0;overflow-wrap:anywhere}",
      ".qa-set-new{font-weight:600}",
      ".qa-set-link{margin-left:4px;color:var(--dsw-alias-link,#4176e6);text-decoration:none;border-radius:3px}",
      ".qa-set-link:hover{text-decoration:underline}",
      ".qa-set-link:focus-visible,.qa-set-btn:focus-visible{outline:2px solid var(--dsw-alias-state-info-primary,#4a7dd6);outline-offset:2px}",
      ".qa-set-err{color:var(--dsw-alias-label-danger,var(--dsw-alias-state-error-primary,#8a4f45))}",
      ".qa-set-foot{display:flex;align-items:center;gap:8px 10px;flex-wrap:wrap;margin-top:10px}",
      ".qa-set-time{flex:1 1 auto;min-width:0;color:var(--dsw-alias-label-tertiary,#8a8f98);font-size:11px;line-height:16px;overflow-wrap:anywhere}",
      ".qa-set-btn{flex:none;display:inline-flex;align-items:center;gap:6px;margin-left:auto;padding:5px 12px;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.12));border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-secondary,#61666b);font-family:inherit;font-size:12px;line-height:18px;cursor:pointer;outline:none;transition:background-color .12s ease,color .12s ease}",
      ".qa-set-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.06));color:var(--dsw-alias-label-primary,inherit)}",
      ".qa-set-btn:disabled{color:var(--dsw-alias-label-tertiary,#8a8f98);cursor:default}",
      // ---- 自动检查更新开关（设置页卡片内 + 插件详情页共用同一行组件）----
      // 行布局对齐宿主设置行（DeveloperToolsRow）：左文案右开关、垂直居中；窄列时文案折行不溢出。
      ".qa-set-prefwrap{margin-top:10px;padding-top:10px;border-top:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.1))}",
      ".qa-set-pref{display:flex;align-items:center;gap:8px 16px;flex-wrap:wrap;min-width:0}",
      ".qa-set-pref-text{flex:1 1 auto;min-width:0}",
      ".qa-set-pref-label{color:var(--dsw-alias-label-primary,inherit);font-size:13px;line-height:20px;overflow-wrap:anywhere}",
      ".qa-set-pref-desc{margin-top:2px;color:var(--dsw-alias-label-tertiary,#8a8f98);font-size:12px;line-height:18px;overflow-wrap:anywhere}",
      // 开关：button[role=switch]，轨道 38×22、旋钮 18（对齐宿主 Switch 的比例）。
      // off 轨道用 border-l2，on 轨道用主按钮填充色；焦点环与页面其它控件一致。
      ".qa-set-switch{position:relative;box-sizing:border-box;display:inline-block;flex:none;width:38px;height:22px;margin:0 0 0 auto;padding:0;border:0;border-radius:999px;background:transparent;cursor:pointer;outline:none;-webkit-appearance:none;appearance:none}",
      ".qa-set-switch-track{position:absolute;inset:0;display:block;border-radius:999px;background:var(--dsw-alias-border-l2,#d3d8df);transition:background-color .15s ease}",
      ".qa-set-switch-track::after{content:\"\";position:absolute;top:2px;left:2px;width:18px;height:18px;border-radius:50%;background:var(--dsw-alias-bg-base,#fff);box-shadow:0 1px 2px rgba(0,0,0,.25);transition:transform .15s ease}",
      ".qa-set-switch[aria-checked=true] .qa-set-switch-track{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary,#4d6bfe))}",
      ".qa-set-switch[aria-checked=true] .qa-set-switch-track::after{transform:translateX(16px)}",
      ".qa-set-switch:hover[aria-checked=false] .qa-set-switch-track{background:var(--dsw-alias-border-l3,var(--dsw-alias-border-l2,#d3d8df))}",
      ".qa-set-switch:focus-visible{outline:2px solid var(--dsw-alias-state-info-primary,#4a7dd6);outline-offset:2px;border-radius:999px}",
      // ---- 插件详情页小节：标题风格对齐详情页其它小节（h4，14px/500），gap 12px ----
      ".qa-det{display:flex;flex-direction:column;gap:12px;min-width:0}",
      ".qa-det-head{display:flex;align-items:baseline;gap:10px}",
      ".qa-det-title{margin:0;color:var(--dsw-alias-label-primary,inherit);font-size:14px;font-weight:500;line-height:20px}",
      ".qa-det-hint{margin:0;color:var(--dsw-alias-label-tertiary,#8a8f98);font-size:12px;line-height:18px;overflow-wrap:anywhere}",
    ].join("");

    // ---- 装配 -------------------------------------------------------------------

    function apply(ctx) {
      var slots = ctx.slots;
      if (slots === undefined) return;

      var styleEl = document.createElement("style");
      styleEl.id = STYLE_ID;
      styleEl.textContent = CSS;
      document.head.appendChild(styleEl);
      ctx.effect(function () {
        return function () {
          if (styleEl.parentNode) styleEl.parentNode.removeChild(styleEl);
        };
      });

      ctx.effect(function () {
        return installSelectionWatch();
      }, "quote-ask: selection watcher");

      slots.inject("conversation.input.dock", function () {
        return slots.register({ name: "conversation.input.dock", id: "quote-ask-dock", order: 19 }, Dock);
      });

      // 设置面板里的一页：版本号 + 更新检查。label 传 thunk（宿主每次渲染重读，切语言即跟随）；
      // SettingsSection 只读渲染 updateStore 快照，不在挂载时再发请求。
      slots.inject("settings.section", function () {
        return slots.register(
          {
            name: "settings.section",
            id: "quote-ask",
            order: 80,
            label: function () {
              return isZh() ? "引用追问" : "Quote Ask";
            },
          },
          SettingsSection
        );
      });

      // 插件详情页（插件管理器）里的选项小节：只在 dsh-quote-ask 自己的 bundle 详情页渲染
      //（组件内部按 subject.kind / pkg.name 把关，其它页面一律返回 null）。
      slots.inject("plugins.detail.section", function () {
        return slots.register(
          { name: "plugins.detail.section", id: "quote-ask-options", order: 40 },
          QuoteAskDetailSection
        );
      });

      console.log("[quote-ask] client ready");
      // 启动时静默检查一次更新：受自动检查偏好控制——关闭时不请求；开启时当天已查过就用缓存，
      // 跨天（或当天还没查过）才请求；没有 window.fetch（如冒烟测试的 jsdom）时什么都不发。
      try {
        updateStore.auto();
      } catch (e) {
        /* 检查更新是可选功能，绝不影响插件加载 */
      }
    }

    exports.apply = apply;
    exports.inject = ["slots"];
    // 单测直接调这几个纯函数（格式拼装、哨兵剥离）
    exports.__test = {
      compose: compose,
      composeItem: composeItem,
      summaryOf: summaryOf,
      sentinel: SENTINEL,
      stripSentinel: stripSentinel,
      withSentinel: withSentinel,
      store: store,
      flushPending: flushPending,
      live: live,
      PLUGIN_VERSION: PLUGIN_VERSION,
      updateCheck: {
        parseVersion: parseVersion,
        compareVersions: compareVersions,
        pickLatestRelease: pickLatestRelease,
        pickLatestTag: pickLatestTag,
        checkForUpdate: checkForUpdate,
      },
      updateStore: updateStore,
      updateStoreReset: function () {
        try {
          updateStore.__resetForTest();
        } catch (e) {
          /* ignore */
        }
      },
      autoCheckPrefs: autoCheckPrefs,
      sameLocalDay: sameLocalDay,
      UPDATE_CACHE_KEY: UPDATE_CACHE_KEY,
      UPDATE_AUTO_KEY: UPDATE_AUTO_KEY,
    };
    return module.exports;
  },
});
