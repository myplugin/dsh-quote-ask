# dsh-quote-ask

DeepSeek Harness（dsh web）的**引用追问**插件：在 AI 的正式回复里选中一段文字 → 就地写一句追问 →
可以连着选好几段、各写各的 → 随主消息**一次性**发出去。

形态走极简：**一条浮层、一行折叠条、一段 Markdown**，不弹卡片、不复述原文、不加标签和快捷键说明。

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
   注入本身都是 `setDraft(引用块 + 原正文)`，发完清空待发送区。
5. **消息里就是普通 Markdown**：原作者会渲染成代码块，由 dsh 自己渲染——本插件**不覆盖**
   `conversation.chat.node`，你的普通消息完全走原生渲染。

## 发给模型的格式

````markdown
引用 1：
```
服务已经重启，三个容器都起来了。
```
追问：容器重启后飞书通道还连着吗？

引用 2：
```
冷启动要等 SSD 缓存热起来，第一次用会慢一点。
```

我这边先按这个结论往下推。
````

- 每条 = `引用 N：` + 代码块原文 +（写了追问才有）`追问：xxx`；多条按序号排列，块与块之间空行。
- 没写追问的条目只带原文（只引用、不提问也成立）。
- 原文里本来就有 ` ``` ` 时围栏自动退化成四个反引号，代码块不会被截断。
- 正文永远跟在引用块后面。

## 与 `@changfenhuang/dsh-annotation` 的差别

| | dsh-annotation | dsh-quote-ask |
|---|---|---|
| 当前会话 id 来源 | `ctx.sessions.list.current` | dock 组件的 `props.sessionId` |
| | dsh `0.1.6-alpha.2` 删除该字段后（issue #64）插件完全失效，取不到会话 id | 不碰那个内部字段，内核改它也不影响 |
| agent 正在跑时回车发送 | 块被宿主 `steerQueue` 通道丢掉，消息发出去但引用没了（issue #61，0.1.5-rc.2 上 100% 复现） | 检测到 `input.phase !== 'plain'` 就**不注入**，引用留在待发送条里，等空闲那次发送带走 |
| 已发出的消息 | 覆盖 `conversation.chat.node`，把块剥成胶囊 | 不覆盖，消息里就是 Markdown，宿主自己渲染 |
| 宿主半 | 有 Node 侧代码 | 空实现（145 字节级），功能全在浏览器侧 |
| 网络请求 | 无 | 无（源码里可 grep 验证：没有 fetch/XHR/WebSocket） |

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
- **宽度对齐**：dock 宽度按 `min(100% - 2*side-clearance, card-max-width)` 算，和输入框卡片严格同宽
  （预览里 700/900/1100/1500 四档实测差值 0）。

## 安装

```sh
dsh plugin --profile web add D:/Code/plugins/dsh-quote-ask     # link 模式：源码在你手上，改完硬刷新即可
# 或从别的机器/仓库装：
# dsh plugin --profile web add <本仓库的绝对路径 或 git+https://...>
```

装完**重启 `dsh web`**（客户端插件在服务启动时注入），然后浏览器硬刷新。

卸载：

```sh
dsh plugin --profile web remove dsh-quote-ask
```

## 开发

免构建，改 `src/client.js` 后浏览器硬刷新就生效（宿主半没内容，不需要重启；只有改 `package.json` /
`cordis.patch.yml` 才需要重启 dsh web 重新组合配置）。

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
dsh --profile web --dump-config | grep quote-ask                     # 组合进树了
ls -l ~/.dsh/profiles/web/node_modules/dsh-quote-ask                  # exports 解析得到
grep -ro "conversation\.input\.dock" \
  "/c/Program Files/nodejs/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/types/client/contract/slots.d.ts"
```

## 已知边界

- **agent 正在跑时不会注入**（有意为之，见上表）：引用会留到下一次空闲发送，待发送条的悬停提示会写明。
- **不给原文加高亮/编号锚点**：原文只在展开列表里可查（dsh-annotation 的编号层级压住会话顶栏是它
  长期未修的 issue #62）。
- 单个会话最多 20 条引用；单条原文 4000 字、追问 2000 字上限。
- 列表存在内存里（模块级 store，按会话隔离）：**刷新页面会丢待发送的引用**——和 dsh-annotation 一致。
- 发送后的消息里能直接看到原文代码块（这是"用 Markdown"的直接后果，不再有折叠胶囊）。

## License

MIT
