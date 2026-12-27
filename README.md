# dsh-quote-ask

DeepSeek Harness（`dsh web` / 桌面客户端）的**引用追问**插件：在 AI 的正式回复里选中一段文字 → 就地写一句追问 →
可以连着选好几段、各写各的 → 随主消息**一次性**发出去。

形态走极简：**一条浮层、一行折叠条、一段 Markdown**，不弹卡片、不复述原文、不加标签和快捷键说明。

Web 端和桌面客户端都能加载：客户端用独立的 `desktop` profile，加载机制与 Web 相同（`dsh.client.platform` 仍是 `'web'`），但两个 profile 互相隔离、要分别安装。见「安装」。

## 一眼看完的流程

1. **选中即问**：在 AI 正式输出里划选文字 → 选区旁边出一个小图标按钮。
   小图标**不抢焦点、不碰选区**——选完直接 Ctrl+C / 右键复制，和没装插件时一模一样。
   只有点了图标，才会打开追问输入框。
2. **点图标才出输入框**：`[ 追问… ] [↑]`，回车加入、Esc 回到小图标（并把原生选区恢复出来，
   方便先复制）。**不显示原文、不放提示文字**——弹窗出现的位置本身就是"在问这一段"的标记。
   选中的文字会有一层淡色高亮（跟随主题色），一直亮到你关掉浮层，随滚动跟着走。
   （Think 思考过程、工具输出、用户消息、输入框里的划选都不触发。）
3. **连选多段**：输入框上方的待发送条**折叠成一行**——只显示最新那条追问 + 一个数量。
   点一下展开全部条目（序号 + 追问 + 对应原文摘要），可逐条删、可全部清空。
   追问写完还能改：点那条追问文字，原地变成多行编辑框（初始高度跟预览时的行数一致，
   打字变多会自动往高长）；回车保存、Shift+回车换行、点别处保存，Esc 取消。
4. **发送才注入**：草稿期输入框始终是干净的（看不到任何标记），只在发送的那一瞬间
   把引用拼到消息最前面。拦截三条发送路径（dsh 0.1.5 实测缺一不可）：
   - 主编辑器回车（`keydown` 捕获，目标必须是 `[data-composer-card]` 内的 Lexical
     `contenteditable`；Shift/Alt+Enter 与 IME 组合中跳过，Ctrl/Meta+Enter 照注）；
   - 点发送按钮（`click` 捕获，凭按钮里的上箭头图标认出主发送键，stop/命令/附件键不动）；
   - 外部/编程式调用 `inputActions.submit`（包装它）。
   注入本身都是 `setDraft(引用 + 原正文)`，发完清空待发送区。
5. **消息里就是普通 Markdown**：`> 引用N：` 那行由 dsh 渲染成引用标签，原文是自己的一段
   代码块、完整可见——本插件**不覆盖** `conversation.chat.node`，你的普通消息完全走原生渲染。

## 发给模型的格式

````markdown
> 引用1：
```
服务已经重启，三个容器都起来了。
```
追问：容器重启后飞书通道还连着吗？

> 引用2：
```
冷启动要等 SSD 缓存热起来，第一次用会慢一点。
```

我这边先按这个结论往下推。
````

- **只有 `> 引用N：` 这一行带 `>`**：dsh 把 `>` 开头的行渲染成**压缩的引用卡片**
  （长文本会省略、要悬停才看得到全文），所以只让标签进卡片，原文和追问留在外面完整显示
  —— 原文必须一眼看得全。
- 每条 = 引用标签 + 代码块原文 +（写了追问才有）`追问：xxx`；多条按序号排列，**块与块之间空一行**。
  这一行里刻意留了一个空格：dsh 渲染已发送消息时，会把紧贴引用的 `\n\n` 换成单个空格
  （引用是行内卡片），裸空行会被吃掉、上一句追问就和「引用2：」挤在同一行。
- 没写追问的条目只带原文（只引用、不提问也成立）。
- 原文里本来就有 ` ``` ` 时围栏自动退化成四个反引号，代码块不会被截断；
  原文中的 Markdown 符号被代码块关住，不会被当成格式解析。
- 正文永远跟在引用后面。

## 其它细节

- **选区高亮是插件自己画的**：只有点了小图标、输入框聚焦之后，浏览器才会把原选区收掉（Chrome 实测
  `getSelection()` 随即变成 `collapsed`），所以"选了哪一段"由插件画一层半透明色块（跟随主题色与滚动）。
  小图标阶段完全不动原生选区，复制流程零影响；Esc 会把原生选区恢复出来并回到小图标。
  原文滚出视口、或从文档里消失（消息重渲染/切会话）时，浮层和高亮一起收起——不留"看不见却还聚焦"的浮层。
- **输入框内滚动不会关掉浮层**：输入文字超出宽度时 `input` 自己会滚动，那个 `scroll` 在 capture 阶段
  同样会流到 window 的监听器上（`scroll` 不冒泡，但捕获阶段照样经过祖先），早期版本会在这里把浮层关掉。
- **只有引用、没打字也能发**：草稿里放一个不可见哨兵字符（U+2063）让宿主的发送按钮别置灰，发送前剥掉。
- **主题跟随**：颜色全部走 dsh 主题变量（`--dsw-alias-*`），深浅两套各自成立；图标是内联自绘 SVG
  （`stroke: currentColor`），没有 emoji。
- **悬浮反馈不透底**：小图标和折叠条都浮在正文上面，悬停底色一律用 dsh 的**实色**悬停色
  `--dsw-alias-interactive-bg-hover-solid`（浅色 `#f1f3f5` / 深色 `#353638`），不用
  `--dsw-alias-interactive-bg-hover` 那类半透明色 —— 半透明底色会把底下的字映出来，看着很花。
  浮层里的发送按钮也不再靠 `opacity` 变淡，改成轻微放大 + 阴影。
- **宽度对齐**：dock 宽度按 `min(100% - 2*side-clearance, card-max-width)` 算，和输入框卡片严格同宽
  （预览里 700/900/1100/1500 四档实测差值 0）。

## 设置页与更新检查

入口有两处（同一个「自动检查更新」开关复用同一组件）：

- **设置 →「引用追问」**：版本徽标、自动检查开关、更新状态与「检查更新」按钮。
- **插件 → dsh-quote-ask 详情页**（`plugins.detail.section`）：一个「选项」小节，放同一个
  「自动检查更新」开关；版本号和「检查更新」仍在设置页。

行为：

- **版本号**：`src/client.js` 里的 `PLUGIN_VERSION` 必须与 `package.json` 的 `version` 一致，
  `node tools/check.mjs` 会直接断言；不一致就失败。宿主半保持空实现，版本不走接口。
- **自动检查更新**：设置页里的开关（默认**开启**，持久化在 `localStorage` key
  `dsh-quote-ask:auto-check:v1`，值 `on` / `off`）。
  - 开启：按**本地日历日**「每天首次打开时检查一次」——当天已成功查过就用缓存不发请求；
    跨天后的首次打开才自动查。
  - 关闭：启动时不再自动查，只能用「检查更新」按钮手动查；已缓存的结果仍会显示。
- **缓存**：成功结果存 `localStorage`（key `dsh-quote-ask:update-check:v1`）；失败不缓存；
  缓存不再按 24 小时过期。
- **手动检查**：「检查更新」按钮始终强制请求，忽略开关与缓存。**只提示、不自动安装**。
- **数据源**：浏览器直连 Gitee API（`Access-Control-Allow-Origin: *`），并行请求
  `releases` 与 `tags`，取 semver 最高的候选：同版本优先 release（链接到发布页，带 release
  名称）；只有 tag 时链接到 tag 页（`/tree/<tag>`）；两边都没有 → 「暂无发布版本」。
  单边请求失败而另一边有候选 → 仍用可用的一边；两边都失败/无法确认 → 「检查更新失败」+ 原因。
- **tag 约定**：`v` + SemVer，例如 `v0.2.0`（不带 `v` 的写法也识别；`latest`、`test` 这类
  非 semver tag 忽略）。本地是正式版时忽略带 `-beta` 等后缀的预发布 tag；本地本身是预发布版时
  才参与比较。发版流程：改 `package.json` 的 `version` → `git tag vX.Y.Z && git push origin vX.Y.Z`
  （需要的话再在 Gitee 建同名 release）→ `npm publish` 发布到 npm。只推 tag 不发布 npm，只有本插件
  自己的 Gitee 检查能发现；dsh 宿主与 dshmarket 的版本检查看的是 npm registry。
- 设置页状态六种：`尚未检查更新` / `正在检查更新…` / `发现新版本 vX.Y.Z`（带详情链接）/
  `已是最新版本` / `暂无发布版本` / `检查更新失败`。

## 安装

两个 profile 互不影响，可以只装一个，也可以都装：

| 用在哪 | profile | 由谁管理 |
|---|---|---|
| `dsh web`（浏览器里用） | `~/.dsh/profiles/web` | PATH 上的 `dsh`（npm 全局安装） |
| DeepSeek Harness 桌面客户端 | `~/.dsh/profiles/desktop` | 客户端自带的 CLI（npm 全局的 `dsh` 管不了它） |

本仓库自带安装脚本（零依赖、Node ESM、Windows / macOS 通用），会按 profile 选对 CLI、装完做静态校验、再打印重启指引：

```sh
node tools/install.mjs --profile web        # 只装 Web
node tools/install.mjs --profile desktop    # 只装桌面客户端
node tools/install.mjs --profile both       # 两个都装（默认）
node tools/install.mjs --dry-run            # 只看计划：解析 profile / CLI / 插件元数据，不执行、不写文件
node tools/install.mjs --verify             # 只做静态校验，不安装
```

### Web（`dsh web`）

```sh
node tools/install.mjs --profile web
# 等价的手动命令（link 模式：源码在你手上，改完硬刷新即可）：
dsh plugin --profile web add D:/Code/dsh-plugins/dsh-quote-ask
# 从 npm 安装（新版本发布 24 小时内可能要写确切版本号，如 dsh-quote-ask@0.1.0）：
dsh plugin --profile web add dsh-quote-ask
# 或从远程装：
dsh plugin --profile web add git+ssh://git@gitee.com/xplugins/dsh-quote-ask.git
# 卸载：
dsh plugin --profile web remove dsh-quote-ask
```

装完**重启 `dsh web`**（客户端插件在服务启动时注入），然后浏览器硬刷新。

### 桌面客户端（Desktop）

桌面客户端用的是独立的 **`desktop` profile**（`~/.dsh/profiles/desktop`，由客户端自己保留和管理），和 Web 的 profile 完全隔离。

- **加载机制和 Web 一样**：`package.json` 里 `dsh.client.platform` 保持 `'web'`，客户端照常按 web 的方式组装 client bundle；不用为桌面端改代码，也不用重新构建 / 打包。
- **只能由客户端自带的 CLI（或应用内插件页）管理**：PATH 上的 npm 全局 `dsh` 会直接拒绝，报 `profile "desktop" is managed exclusively by the Electron application`。脚本检测到这条错误会提示改用客户端 CLI 或应用内安装。
- **前提**：desktop profile 必须先被客户端初始化过 —— 启动过一次客户端（它会生成 `~/.dsh/profiles/desktop/package.json`）。如果安装时 CLI 提示需要退出应用，先完全退出客户端再试。

两种安装方式，任选其一：

1. **应用内（推荐）**：桌面客户端侧边栏「插件」→「添加插件」→ 填本目录的**绝对路径**（如 `D:/Code/dsh-plugins/dsh-quote-ask`）或 npm 包名 `dsh-quote-ask` → 安装。
2. **命令行**：

```sh
node tools/install.mjs --profile desktop
# 脚本会自动探测客户端自带的 CLI（Windows 默认在
# %LOCALAPPDATA%\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd，
# macOS 在 /Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh）；
# 客户端装在别的位置时用 --dsh "<dsh.cmd 的绝对路径>" 指定。
```

等价的纯手动命令（把客户端安装目录换成你自己的）：

```sh
"<客户端安装目录>/resources/runtime/cli/bin/dsh.cmd" plugin \
  --profile desktop add D:/Code/dsh-plugins/dsh-quote-ask
```

**装完必须重启客户端才会加载**：应用运行中也可以安装（能装成功），但当前进程不会加载新插件 —— 用菜单「重启应用与 Host」，或完全退出客户端后重新打开。

**验证**：

```sh
node tools/install.mjs --profile desktop --verify
```

会逐项打印：`dependencies` 里的 `link:` 指向本目录、`dsh.profile.bundles` 含 `dsh-quote-ask`、`node_modules/dsh-quote-ask/package.json` 可读、`dsh.client.platform === 'web'`、`exports["./client"]` 与 `dsh.bundle.patch` 指向的文件存在。重启客户端后，在 AI 回复里划选文字、选区旁出现小图标即加载成功。

卸载：应用内「插件」页移除，或 `"<客户端安装目录>/resources/runtime/cli/bin/dsh.cmd" plugin --profile desktop remove dsh-quote-ask`。

### 一起装 / 参数说明

`node tools/install.mjs` 默认 `--profile both`，先 web 后 desktop；任一 profile 安装或校验失败都会以非零退出并打印诊断。

| 参数 | 说明 |
|---|---|
| `--profile <web\|desktop\|both>` | 要安装的 profile，默认 `both` |
| `--dsh <路径>` | 指定 CLI；不指定时 web 用 PATH 上的 `dsh`，desktop 自动探测客户端自带 CLI |
| `--dry-run` | 只打印计划，不执行命令、不写任何文件 |
| `--verify` | 只做静态校验，不安装（无需 CLI） |
| `-h`, `--help` | 用法 |

脚本零依赖，Node 18+ 即可。`DSH_HOME` 可覆盖 harness home；桌面 CLI 装在非默认位置时可用 `DSH_DESKTOP_CLI` 指定。

## 开发

免构建，改 `src/client.js` 后浏览器硬刷新就生效（宿主半没内容，不需要重启；只有改 `package.json` /
`cordis.patch.yml` 才需要重启 dsh web 重新组合配置）。桌面客户端装的是指向本目录的 link，改完不用重新安装，
重启客户端（菜单「重启应用与 Host」）就能拿到新 bundle。

```sh
node tools/check.mjs          # 一键：语法 → 冒烟测试 → 预览页（依赖自动装在临时目录，不进仓库）
node test/client-smoke.mjs    # 单独跑冒烟测试（真 React 18 + jsdom：Markdown 拼装、store 隔离、折叠条、发送注入、哨兵、一行浮层都真跑）
node test/preview.mjs         # 单独生成预览页（深/浅两套主题，静态 HTML）

# 单独跑测试/预览需要临时依赖：QUOTEASK_TEST_DEPS=%LOCALAPPDATA%/Temp/dsh-plugin-deps
# （react 18.3.1 + react-dom 18.3.1 + jsdom；`node tools/check.mjs --deps-only` 可单独准备依赖）
```

截图见 `test/shots/preview-light.png` / `preview-dark.png`。

装好后可以做的静态检查（不用重启）：

```sh
node tools/install.mjs --profile both --verify                        # 两个 profile 的依赖 / bundles / 入口一次校验完
dsh --profile web --dump-config | grep quote-ask                     # web 组合进树了
ls -l ~/.dsh/profiles/web/node_modules/dsh-quote-ask                  # exports 解析得到
grep -ro "conversation\.input\.dock" \
  "<dsh 安装目录>/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/types/client/contract/slots.d.ts"
```

## 已知边界

- **agent 正在跑时不会注入**（有意为之，见「发送才注入」）：引用会留到下一次空闲发送，待发送条的悬停提示会写明。
- **不给原文加高亮/编号锚点**：原文只在展开列表里可查，不在会话顶栏压一层编号层级。
- 单个会话最多 20 条引用；单条原文 4000 字、追问 2000 字上限。
- 列表存在内存里（模块级 store，按会话隔离）：**刷新页面会丢待发送的引用**。
- 发送后的消息里，每条引用前面是一个引用标签（`引用N：`），原文仍是完整的代码块
  （这是"用 Markdown"的直接后果，不再有折叠胶囊）。

## 相关推荐

- [`tampermonkey-ai-enhance`](https://gitee.com/xplugins/tampermonkey-ai-enhance) — 在网页端 AI 对话里实现类似引用追问能力的油猴脚本。

## License

MIT
