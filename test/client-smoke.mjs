// Client 半边冒烟测试：真 React 18 + jsdom 渲染输入框上方的待发送条，并把发送注入、哨兵、
// Markdown 拼装、选区浮层真跑一遍。依赖装在临时目录，不装进本仓库。
// 跑法：QUOTEASK_TEST_DEPS=<dir with react/react-dom/jsdom> node test/client-smoke.mjs
//       默认 %LOCALAPPDATA%/Temp/quoteask-react
//
// 极简版的三条硬要求，这里逐条锁住：
//   · 浮层只有一行：一个 input + 一个 button，没有其它可见文字（不显示原文/标签/提示）
//   · 待发送区折叠态只显示最新一条追问 + 数量，点开才看全部
//   · 消息格式是 Markdown（> 引用N：+ 代码块 + 追问：），不再覆盖 conversation.chat.node
import path from 'node:path'
import fs from 'node:fs'
import assert from 'node:assert'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const DEPS = process.env.QUOTEASK_TEST_DEPS || path.join(process.env.LOCALAPPDATA || '', 'Temp', 'quoteask-react')
const req = createRequire(path.join(DEPS, 'package.json'))
const React = req('react')
const { createRoot } = req('react-dom/client')
const { JSDOM } = req('jsdom')
const act = React.act
const h = React.createElement

const SESSION = 'sess-quote-ask'
const OTHER = 'sess-other'

// ---- 假的浏览器环境 --------------------------------------------------------------

// DOM 夹具对齐 dsh-client-ui-chat / ui-conversation 0.2.1 的真实结构（源码位置见 README / 审计报告）：
//   · 会话滚动区 [data-conversation-scroll] 里同时含 chat flow 与 composerSeat（输入框卡片）
//     （ui-conversation lib/client.js:17862-17877）
//   · 每条消息被包在 flowItem 里，data-chat-flow-kind = 节点 kind（ui-chat lib/client.js:3802-3824）
//   · 思考块 ReasoningRow 带 data-variant="think"（ui-chat lib/client.js:6193-6198），
//     0.2.1 还可能把过程呈现成独立的 turn-process flow item
//   · 输入框卡片带 data-composer-card，Lexical 编辑器带 data-lexical-editor="true"
//     （ui-conversation lib/client.js:18987-19036 / Lexical setAttribute）
//   · 发送按钮是卡片里的 button，图标 path 以 M8.3125 0.980183 开头（ui-conversation lib/client.js:19124-19155）
const dom = new JSDOM(
  `<!doctype html><html lang="zh-CN"><body>
     <div data-conversation-scroll id="scroll">
       <div data-slot="conversation.chat.flow" id="flow">
         <div class="flowItem" data-chat-flow-kind="assistant-step" id="step1"><p id="p1">这是助手回复里的一段话，可以选中它提问。</p></div>
         <div class="flowItem" data-chat-flow-kind="assistant-step" id="step2">
           <div data-variant="think" id="think1"><p id="thinkp">思考过程里的文字</p></div>
           <p id="p2">正式回复的文字。</p>
         </div>
         <div class="flowItem" data-chat-flow-kind="user" id="step3"><p id="p3">用户自己说的话</p></div>
         <div class="flowItem" data-chat-flow-kind="turn-process" id="proc1"><p id="procP">过程汇总里的文字（0.2.x 的 turn-process 呈现）</p></div>
       </div>
       <div data-composer-card id="composer">
         <div contenteditable="true" data-lexical-editor="true" id="ed"></div>
         <button type="button" id="attachBtn" aria-label="附件"><svg viewBox="0 0 16 16"><path d="M2 12L12 2"></path></svg></button>
         <button type="button" id="sendBtn" aria-label="发送"><svg viewBox="0 0 16 16"><path d="M8.3125 0.980183C8.66767 1.0531 8.97902 1.20418 9.2627 1.43233C9.48724 1.61297 9.73029 1.85793 9.97949 2.10714L14.707 6.83468L13.293 8.24874L9 3.95577V15.0417H7V3.95577L2.70703 8.24874L1.29297 6.83468L6.02051 2.10714C6.26971 1.85793 6.51277 1.61297 6.7373 1.43233C6.97662 1.23986 7.28445 1.04402 7.6875 0.980183C7.8973 0.947006 8.1031 0.95516 8.3125 0.980183Z"></path></svg></button>
       </div>
     </div>
     <div class="flowItem" data-chat-flow-kind="assistant-step" id="outsideStep"><p id="outsideP">会话滚动区以外（如消息预览/轨迹面板）的助手文字</p></div>
     <div id="root"></div>
   </body></html>`,
  { url: 'http://127.0.0.1:3080/', pretendToBeVisual: true }
)
globalThis.window = dom.window
globalThis.document = dom.window.document
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
globalThis.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window)
globalThis.cancelAnimationFrame = dom.window.cancelAnimationFrame.bind(dom.window)
globalThis.IS_REACT_ACT_ENVIRONMENT = true
// React dev 的 input 值 polyfill 在 jsdom 里调 IE 专用的 detachEvent/attachEvent，真浏览器都有，
// 这里打两个空函数免得每个聚焦 input 的事件都刷一屏 TypeError 噪音（断言不受影响）。
for (const k of ['attachEvent', 'detachEvent']) {
  if (typeof dom.window.Element.prototype[k] !== 'function') {
    dom.window.Element.prototype[k] = function () {}
  }
}

// ---- 加载 client 半边（ModuleLoader bundle）--------------------------------------

let bundle = null
dom.window.__ModuleLoader__ = { load(opts) { bundle = opts } }
await import(pathToFileURL(path.join(import.meta.dirname, '..', 'src', 'client.js')).href)
assert.ok(bundle && typeof bundle.factory === 'function', 'window.__ModuleLoader__.load 没有被调用')
assert.strictEqual(bundle.id, 'dsh-quote-ask')

const mod = bundle.factory((name) => (name === 'react' ? React : req(name)))
assert.strictEqual(typeof mod.apply, 'function')
assert.deepStrictEqual(mod.inject, ['slots'])
const T = mod.__test
assert.ok(T && typeof T.compose === 'function' && typeof T.summaryOf === 'function', '应导出纯函数供单测')

// ---- 1. 消息格式：Markdown（> 引用N：+ 代码块 + 追问：）------------------------------------

const items = [
  { id: 'a', quoted: '第一段被引用的原文', ask: '这句里的「它」指什么？' },
  { id: 'b', quoted: '第二段 <带尖括号> & 和与号', ask: '' },
]
const composed = T.compose('这是我的正文', items)
assert.ok(
  composed.startsWith('> 引用1：\n```\n第一段被引用的原文'),
  '第一条必须是「> 引用1：」+ 代码块（只有标签行带 >）：' + JSON.stringify(composed.slice(0, 40))
)
assert.ok(composed.includes('> 引用2：'), '多条按序号排')
assert.ok(composed.endsWith('这是我的正文'), '正文跟在引用后面')
// 两条之间必须有一条空行，而且空行里刻意留一个空格：
// dsh 渲染消息时会把紧贴引用的 "\n\n" 换成单个空格（引用是行内卡片），裸空行会被吃掉，
// 结果就是上一句追问和「引用2：」挤在同一行。
assert.ok(
  composed.includes('？\n \n> 引用2：'),
  '两条引用之间要有一条空行（空行里带一个空格）不被宿主吃掉：' + JSON.stringify(composed.slice(-180))
)
assert.deepStrictEqual(
  composed.split('\n').filter((line) => line.startsWith('>')),
  ['> 引用1：', '> 引用2：'],
  '只有「引用N：」这几行带 >，原文/追问/分隔空行都不带'
)
assert.strictEqual((composed.match(/```/g) || []).length, 4, '两条各一对代码块围栏')
assert.strictEqual((composed.match(/追问：/g) || []).length, 1, '没写追问的条目不写「追问：」')
assert.ok(composed.includes('```\n追问：这句里的「它」指什么？'), '追问紧跟在代码块后面，且不在引用里')
assert.ok(composed.includes('\n第二段 <带尖括号> & 和与号\n'), 'Markdown 不做转义，原文原样进代码块')
// 只有标签行带 `>`：引用卡片是压缩显示的（长文本省略），原文/追问进了卡片就看不清了
const multiLine = T.composeItem({ quoted: '第一行\n\n第三行', ask: '追问第一行\n追问第二行' }, 0)
const mlLines = multiLine.split('\n')
assert.strictEqual(mlLines[0], '> 引用1：', '第一行就是「> 引用1：」：' + JSON.stringify(multiLine))
assert.ok(
  mlLines.slice(1).every((line) => !line.startsWith('>')),
  '除了标签行，其余行都不能带 >（否则会被当成引用卡片、原文被压缩省略）：' + JSON.stringify(multiLine)
)
assert.ok(multiLine.includes('第一行\n\n第三行'), '原文里的空行原样保留，不做改写：' + JSON.stringify(multiLine))
assert.ok(multiLine.includes('追问：追问第一行\n追问第二行'), '多行追问原样保留，不加 >')
// 只有引用、没打字
const onlyQuotes = T.compose('', items)
assert.ok(onlyQuotes.endsWith('```'), '没有正文时消息以代码块收尾：' + JSON.stringify(onlyQuotes.slice(-8)))
assert.strictEqual(T.compose(T.withSentinel(''), items), onlyQuotes, '哨兵必须在组块时被剥掉')
assert.strictEqual(T.stripSentinel('abc' + T.sentinel), 'abc')
assert.strictEqual(T.compose('原文', []), '原文', '没有引用时草稿原样返回')
// 原文自己带三反引号 → 围栏退化成四个，免得代码块被截断
const nested = T.composeItem({ quoted: 'a\n```\nb', ask: '' }, 0)
assert.ok(nested.includes('````'), '原文含 ``` 时要用四反引号围栏：' + JSON.stringify(nested))
// 列表条目的展示文案
assert.strictEqual(T.summaryOf(items[0]), '这句里的「它」指什么？', '有追问就显示追问')
assert.strictEqual(T.summaryOf(items[1]), '第二段 <带尖括号> & 和与号', '没追问就退回原文摘要')
assert.strictEqual(T.summaryOf({ quoted: '多\n行\n原文', ask: '' }), '多 行 原文', '摘要把换行折成空格')

// ---- 2. store：按会话隔离 ------------------------------------------------------------------

T.store.add(SESSION, '甲', '问题甲')
T.store.add(OTHER, '乙', '')
assert.strictEqual(T.store.items(SESSION).length, 1)
assert.strictEqual(T.store.items(OTHER).length, 1, '不同会话各存各的')
T.store.remove(OTHER, T.store.items(OTHER)[0].id)
assert.strictEqual(T.store.items(OTHER).length, 0)
assert.strictEqual(T.store.items(SESSION).length, 1, '删别的不该影响本会话')
T.store.clear(SESSION)
assert.strictEqual(T.store.items(SESSION).length, 0)

// ---- 3. apply：只注册 dock 一个槽位（不再覆盖 chat.node）-----------------------------------

const registered = {}
const slots = {
  inject(name, cb) {
    const r = cb()
    registered[name] = registered[name] || []
    registered[name].push(r)
  },
  register(meta, Comp) {
    return { meta, Comp }
  },
}
const cleanups = []
mod.apply({
  slots,
  effect(fn, label) {
    const c = fn()
    cleanups.push({ label, c })
    return () => {}
  },
})
assert.deepStrictEqual(
  Object.keys(registered),
  ['conversation.input.dock', 'settings.section'],
  '只应注册输入框上方的 dock 与设置页两个槽位'
)
assert.strictEqual(registered['conversation.input.dock'][0].meta.id, 'quote-ask-dock')
// 设置页注册项：id / order / label thunk / 组件本体
const settingsReg = registered['settings.section'][0]
assert.strictEqual(settingsReg.meta.id, 'quote-ask')
assert.strictEqual(settingsReg.meta.order, 80)
assert.strictEqual(typeof settingsReg.meta.label(), 'string')
assert.ok(settingsReg.meta.label().length > 0, '设置页 label() 应返回非空字符串')
assert.strictEqual(typeof settingsReg.Comp, 'function', '设置页要带可渲染的组件')
assert.ok(cleanups.length >= 2, '样式与选区监听都要挂 effect 以便卸载')
const css = document.getElementById('dsh-quote-ask-style').textContent
assert.ok(css.includes('.qa-dock{position:relative'), 'dock 自身不占高度')
assert.ok(css.includes('min(calc(100% - 2 * var(--dsh-composer-side-clearance,16px))'), 'dock 宽度按卡片的算术对齐')
assert.ok(css.includes('var(--dsw-alias-'), '颜色全部走 dsh 主题变量')
assert.ok(!/#fff\b/.test(css.replace(/var\([^)]*\)/g, '')), '不该有硬编码的白色（深色主题会瞎）')
assert.ok(!css.includes('.qa-bubble'), '不再有覆盖消息气泡的样式残留')
assert.ok(css.includes('--qa-hover-solid:var(--dsw-alias-interactive-bg-hover-solid'), '浮层的悬停底色要用实色 token（半透明会把底下的字映上来）')
assert.ok(css.includes('.qa-toggle:hover{background:var(--qa-hover-solid'), '折叠条悬停也别用半透明色')
assert.ok(document.getElementById('dsh-quote-ask-popup-style'), '选区浮层样式要注入')

// 小图标浮在正文上：悬停必须是不透明反馈，不能是半透明底色、也不能靠 opacity 变透明
const popupCss = document.getElementById('dsh-quote-ask-popup-style').textContent
const triggerHover = popupCss.slice(popupCss.indexOf('#dsh-quote-ask-popup-trigger:hover'))
assert.ok(triggerHover.startsWith('#dsh-quote-ask-popup-trigger:hover{'), '应有小图标的悬停规则')
const triggerHoverRule = triggerHover.slice(0, triggerHover.indexOf('}') + 1)
assert.ok(triggerHoverRule.includes('background:var(--qa-hover-solid'), '小图标悬停底色必须是实色：' + triggerHoverRule)
assert.ok(!/opacity/.test(triggerHoverRule), '小图标悬停不能靠 opacity 变透明：' + triggerHoverRule)
assert.ok(!triggerHoverRule.includes('interactive-bg-hover,'), '小图标悬停不能再用半透明的 hover token：' + triggerHoverRule)
assert.ok(!/button:hover\{opacity/.test(popupCss), '浮层里的按钮悬停也不该用 opacity（底下的原文会透上来）')

const Dock = registered['conversation.input.dock'][0].Comp

// ---- 4. dock 折叠态：空列表不渲染；有列表 → 最新追问 + 数量 -------------------------------

const setDrafts = []
const submits = []
const inputActions = {
  setDraft: (t) => setDrafts.push(t),
  submit: () => submits.push('original'),
}
const props = {
  sessionId: SESSION,
  inputActions,
  useInput: (sel) => sel({ draft: '', phase: 'plain' }),
}
const root = createRoot(document.getElementById('root'))
const click = (el) => el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
const q = (sel) => document.querySelector(sel)
const qa = (sel) => Array.from(document.querySelectorAll(sel))
const ed = document.getElementById('ed')
const sendBtn = document.getElementById('sendBtn')
const attachBtn = document.getElementById('attachBtn')

await act(async () => {
  root.render(h('div', null, h(Dock, props)))
})
assert.strictEqual(q('.qa-dock'), null, '没有待发送引用时不应渲染任何东西')

await act(async () => {
  T.store.add(SESSION, '这是被引用的第一段', '第一段什么意思？')
})
assert.ok(q('.qa-dock'), '有引用时应渲染待发送条')
assert.strictEqual(q('.qa-toggle-text').textContent, '第一段什么意思？', '折叠态显示最新那条追问')
assert.strictEqual(q('.qa-count').textContent, '1', '旁边要有数量')
assert.strictEqual(q('.qa-list'), null, '折叠态不列明细')

await act(async () => {
  T.store.add(SESSION, '第二段原文', '那第二段呢？')
})
assert.strictEqual(q('.qa-count').textContent, '2', '数量要跟着涨')
assert.strictEqual(q('.qa-toggle-text').textContent, '那第二段呢？', '显示最新那条（第 2 条）')

assert.ok(qa('.qa-ico').length >= 1, '图标是自绘 SVG')
assert.strictEqual(q('.qa-ico').getAttribute('stroke'), 'currentColor', '图标跟随主题色')
assert.ok(!/[\u{1F300}-\u{1FAFF}\u2700-\u27BF]/u.test(document.body.textContent), '界面里不应出现 emoji 图标')
assert.ok(q('.qa-toggle').getAttribute('title').includes('随消息'), '悬停提示应说明发送行为')
assert.ok(setDrafts.includes(T.sentinel), '空草稿 + 有引用时应写入哨兵，让发送按钮可用：' + JSON.stringify(setDrafts))

// ---- 5. 点开 → 全部条目、单条删、全部清空 -------------------------------------------------

await act(async () => {
  click(q('.qa-toggle'))
})
assert.ok(q('.qa-list'), '点一下应展开全部')
assert.strictEqual(qa('.qa-row').length, 2)
assert.strictEqual(qa('.qa-row-ask')[0].textContent, '第一段什么意思？')
assert.strictEqual(qa('.qa-row-quoted')[0].textContent, '这是被引用的第一段', '展开后能看到对应的原文摘要')
assert.strictEqual(q('.qa-toggle').getAttribute('aria-expanded'), 'true', '展开状态要能被读屏软件读到')
assert.ok(q('.qa-clear-all'), '展开后有全部清空')

await act(async () => {
  click(qa('.qa-row-remove')[0])
})
assert.strictEqual(T.store.items(SESSION).length, 1, '单条删除生效')
assert.strictEqual(T.store.items(SESSION)[0].ask, '那第二段呢？', '删掉的是被点的那条')
assert.strictEqual(q('.qa-toggle-text').textContent, '那第二段呢？', '删完仍显示剩下的最新一条')

await act(async () => {
  click(q('.qa-toggle'))
})
assert.strictEqual(q('.qa-list'), null, '再点一下收起')

// ---- 5b. 点追问文字 → 原地改，回车保存、Esc 取消 ------------------------------------------

await act(async () => {
  T.store.clear(SESSION) // 上一组删到只剩一条，这里重新铺两条专供编辑
  T.store.add(SESSION, '这是被引用的第一段', '第一段什么意思？')
  T.store.add(SESSION, '第二段原文', '那第二段呢？')
})
await act(async () => {
  click(q('.qa-toggle'))
})
assert.strictEqual(qa('.qa-row').length, 2)
setDrafts.length = 0 // 后面断言“编辑回车不触发注入”，先清零前面攒下的哨兵写入
await act(async () => {
  click(qa('.qa-row-ask')[0])
})
const editInput = q('.qa-row-edit')
assert.ok(editInput, '点追问文字应变出编辑框')
assert.strictEqual(editInput.tagName, 'TEXTAREA', '长追问用多行编辑框，不再是单行 input')
assert.strictEqual(editInput.value, '第一段什么意思？', '编辑框里是原来的追问')
assert.strictEqual(editInput.getAttribute('rows'), '1', 'jsdom 无布局量不到高度，兜底 1 行（真浏览器按预览行数）')
assert.strictEqual(qa('.qa-row-ask').length, 1, '编辑中的那条文字变编辑框，只剩另一条是文字')
// Shift+回车是换行，不保存不退出
editInput.value = '第一行\n第二行'
await act(async () => {
  editInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, shiftKey: true }))
})
assert.ok(q('.qa-row-edit'), 'Shift+回车换行，不应退出编辑')
assert.strictEqual(T.store.items(SESSION)[0].ask, '第一段什么意思？', '换行时 store 不动')
// Esc 取消：store 不动
await act(async () => {
  editInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
})
assert.strictEqual(q('.qa-row-edit'), null, 'Esc 应退出编辑')
assert.strictEqual(T.store.items(SESSION)[0].ask, '第一段什么意思？', 'Esc 取消后原文案不动')
// 回车保存：store 更新，折叠条不受影响（改的不是最新一条）
await act(async () => {
  click(qa('.qa-row-ask')[0])
})
const editInput2 = q('.qa-row-edit')
assert.ok(editInput2, '应能再次进入编辑')
editInput2.value = '第一段到底什么意思？'
await act(async () => {
  editInput2.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
})
assert.strictEqual(q('.qa-row-edit'), null, '回车应退出编辑')
assert.strictEqual(T.store.items(SESSION)[0].ask, '第一段到底什么意思？', '回车保存新文案')
assert.strictEqual(qa('.qa-row-ask')[0].textContent, '第一段到底什么意思？', '行内显示同步更新')
assert.strictEqual(q('.qa-toggle-text').textContent, '那第二段呢？', '改的不是最新一条，折叠条不动')
// 改最新一条，折叠条跟着变
await act(async () => {
  click(qa('.qa-row-ask')[1])
})
const editInput3 = q('.qa-row-edit')
editInput3.value = '第二段又是什么意思？'
await act(async () => {
  editInput3.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
})
assert.strictEqual(q('.qa-toggle-text').textContent, '第二段又是什么意思？', '改最新一条，折叠条同步')
// 编辑中按回车不能误触发送注入（编辑框是普通 input，不在 Lexical 编辑器里）
assert.strictEqual(setDrafts.length, 0, '编辑框回车只保存，不应触发发送注入')
await act(async () => {
  click(q('.qa-toggle'))
})

// ---- 6. 发送注入：submit 被包装，草稿在提交前才被拼上 Markdown ----------------------------

await act(async () => {
  T.store.clear(SESSION) // 上一组剩了一条，这里要从干净状态验注入
})
await act(async () => {
  T.store.add(SESSION, '要追问的原文', '怎么做？')
})
setDrafts.length = 0
submits.length = 0
const withDraft = Object.assign({}, props, { useInput: (sel) => sel({ draft: '我的正文', phase: 'plain' }) })
await act(async () => {
  root.render(h('div', null, h(Dock, withDraft)))
})
await act(async () => {
  inputActions.submit()
  await new Promise((r) => setTimeout(r, 0))
})
assert.strictEqual(setDrafts.length, 1, '提交前应把带引用的草稿写回输入框，实际 ' + setDrafts.length + ' 次')
assert.ok(setDrafts[0].includes('> 引用1：\n```\n要追问的原文\n```'), '写回的是 Markdown 引用：' + JSON.stringify(setDrafts[0]))
assert.ok(setDrafts[0].endsWith('我的正文'), '正文要留在消息里：' + setDrafts[0])
assert.strictEqual(T.store.items(SESSION).length, 0, '注入后待发送列表清空')
assert.deepStrictEqual(submits, ['original'], '宿主原本的提交仍要被执行')

// ---- 6b. 回车捕获：真实 composer 是 Lexical contenteditable（旧代码按 TEXTAREA 判，线上永远不触发）

await act(async () => {
  T.store.add(SESSION, '回车注入的原文', '回车能带上吗？')
})
setDrafts.length = 0
await act(async () => {
  root.render(h('div', null, h(Dock, Object.assign({}, props, { useInput: (sel) => sel({ draft: '正文', phase: 'plain' }) }))))
})
await act(async () => {
  ed.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
})
assert.strictEqual(setDrafts.length, 1, '编辑器里回车应触发注入，实际 ' + setDrafts.length + ' 次')
assert.ok(setDrafts[0].includes('> 引用1：\n```\n回车注入的原文\n```'), '注入的是 Markdown 引用：' + JSON.stringify(setDrafts[0]))
assert.ok(setDrafts[0].endsWith('正文'), '正文保留')
assert.strictEqual(T.store.items(SESSION).length, 0, '注入后待发送列表清空')

// Shift+Enter（换行）、IME 组合中、Alt+Enter 都不该注入
await act(async () => {
  T.store.add(SESSION, '换行不该注入', '嗯？')
})
setDrafts.length = 0
await act(async () => {
  ed.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, shiftKey: true }))
  ed.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, altKey: true }))
})
assert.strictEqual(setDrafts.length, 0, 'Shift/Alt+Enter 不该注入')
assert.strictEqual(T.store.items(SESSION).length, 1, '引用必须留着')
try {
  await act(async () => {
    ed.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }))
  })
  assert.strictEqual(setDrafts.length, 0, 'IME 组合中的回车（候选字上屏）不该注入')
} catch (e) {
  // jsdom 若不支持 isComposing 初始化则跳过这一断言
}
assert.strictEqual(T.store.items(SESSION).length, 1, '引用必须留着')
// Ctrl+Enter 也是提交（accelerated），要注入
await act(async () => {
  ed.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ctrlKey: true }))
})
assert.strictEqual(setDrafts.length, 1, 'Ctrl+Enter 提交同样要注入')
assert.strictEqual(T.store.items(SESSION).length, 0)

// ---- 6c. 发送按钮点击捕获：按钮走 keyboard.submit，不经过 inputActions.submit 包装

await act(async () => {
  T.store.add(SESSION, '按钮注入的原文', '按钮能带上吗？')
})
setDrafts.length = 0
submits.length = 0
await act(async () => {
  root.render(h('div', null, h(Dock, Object.assign({}, props, { useInput: (sel) => sel({ draft: '正文2', phase: 'plain' }) }))))
})
await act(async () => {
  click(sendBtn)
})
assert.strictEqual(setDrafts.length, 1, '点发送按钮应触发注入，实际 ' + setDrafts.length + ' 次')
assert.ok(setDrafts[0].includes('按钮注入的原文'), '引用写进草稿：' + JSON.stringify(setDrafts[0]))
assert.strictEqual(T.store.items(SESSION).length, 0, '注入后待发送列表清空')

// 附件/命令等别的按钮点了不该注入；禁用的发送按钮点了也不该注入
await act(async () => {
  T.store.add(SESSION, '留着别动', '嗯？')
})
setDrafts.length = 0
await act(async () => {
  click(attachBtn)
})
assert.strictEqual(setDrafts.length, 0, '点附件按钮不该注入')
assert.strictEqual(T.store.items(SESSION).length, 1, '引用必须留着')
sendBtn.disabled = true
await act(async () => {
  click(sendBtn)
})
assert.strictEqual(setDrafts.length, 0, '禁用的发送按钮不该注入')
sendBtn.disabled = false
await act(async () => {
  T.store.clear(SESSION)
})

// ---- 7. agent 正在跑（queue/steer）时不注入，引用留着不丢 --------------------------------

await act(async () => {
  T.store.add(SESSION, '运行中选的原文', '等我')
})
await act(async () => {
  root.render(h('div', null, h(Dock, Object.assign({}, props, { useInput: (sel) => sel({ draft: '排队中的话', phase: 'queue' }) }))))
})
setDrafts.length = 0
submits.length = 0
await act(async () => {
  inputActions.submit()
  await new Promise((r) => setTimeout(r, 0))
})
assert.strictEqual(setDrafts.length, 0, 'queue 状态下不该写草稿（那条通道会丢块）')
assert.strictEqual(T.store.items(SESSION).length, 1, '引用必须留着，等下一条空闲消息带走')
assert.deepStrictEqual(submits, ['original'], '原提交照常执行')
assert.ok(q('.qa-toggle').getAttribute('title').includes('运行中'), 'busy 时提示要说明引用什么时候发出去')
await act(async () => {
  T.store.clear(SESSION)
})

// ---- 8. 选区浮层：只有一行（input + button），只在 AI 正式输出里触发 ----------------------

function fakeSelection(node, text, rect) {
  const range = {
    commonAncestorContainer: node,
    startContainer: node,
    getBoundingClientRect: () => rect,
    getClientRects: () => [rect],
    intersectsNode: (n) => n.contains(node),
    cloneRange: () => range,
  }
  return {
    isCollapsed: false,
    rangeCount: 1,
    toString: () => text,
    removeAllRanges: () => {},
    getRangeAt: () => range,
  }
}
const rect = { left: 100, top: 300, right: 400, bottom: 320, width: 300, height: 20 }
const stepP = document.getElementById('p1')
const thinkP = document.getElementById('thinkp')
const userP = document.getElementById('p3')

// 回到有会话 id 的渲染（浮层的加入按钮要写进当前会话）
await act(async () => {
  root.render(h('div', null, h(Dock, props)))
})

async function fireSelection(node, text) {
  dom.window.getSelection = () => fakeSelection(node, text, rect)
  await act(async () => {
    document.dispatchEvent(new dom.window.MouseEvent('pointerup', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 40))
  })
}

await fireSelection(stepP.firstChild, '助手回复里的一段话')
// 第一段：只出小图标，不出输入框，不抢焦点，不碰选区
const trigger = document.getElementById('dsh-quote-ask-popup-trigger')
assert.ok(trigger, 'AI 正式回复里选中文字应先出一个小图标')
assert.strictEqual(trigger.tagName, 'BUTTON', '小图标是个按钮')
assert.strictEqual(document.getElementById('dsh-quote-ask-popup'), null, '没点图标之前不该出输入框')
assert.strictEqual(document.getElementById('dsh-quote-ask-popup-hl'), null, '没点图标之前不该画高亮')
assert.strictEqual(trigger.textContent.trim(), '', '小图标里只有 SVG，没有文字')
assert.ok(trigger.querySelector('svg'), '小图标用自绘 SVG')
assert.strictEqual(document.activeElement, document.body, '小图标不能抢焦点（否则 Ctrl+C 就断了）')

// 右键流程（原生复制菜单）：pointerdown/up 都是 button 2，图标和选区都不该动
await act(async () => {
  stepP.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, button: 2 }))
  stepP.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true }))
  stepP.dispatchEvent(new dom.window.MouseEvent('pointerup', { bubbles: true, button: 2 }))
  await new Promise((r) => setTimeout(r, 40))
})
assert.ok(document.getElementById('dsh-quote-ask-popup-trigger'), '右键菜单流程不能把小图标弄掉')
assert.strictEqual(document.getElementById('dsh-quote-ask-popup'), null, '右键不能误开输入框')

// 点小图标 → 第二段：输入框 + 高亮
await act(async () => {
  click(document.getElementById('dsh-quote-ask-popup-trigger'))
})
const popup = document.getElementById('dsh-quote-ask-popup')
assert.ok(popup, '点了小图标才出输入框')
assert.strictEqual(popup.children.length, 2, '浮层里只该有输入框和按钮两个元素')
assert.strictEqual(popup.children[0].tagName, 'INPUT', '第一个是单行输入框')
assert.strictEqual(popup.children[0].type, 'text', '输入框必须是单行 input（不是 textarea）')
assert.strictEqual(popup.children[1].tagName, 'BUTTON', '第二个是按钮')
assert.strictEqual(popup.textContent.trim(), '', '除输入框和按钮外不该有任何可见文字（不显示原文/标签/提示）')
assert.deepStrictEqual(
  Array.from(popup.children).map((el) => el.tagName),
  ['INPUT', 'BUTTON'],
  '浮层里只有 input 和 button 这两个元素'
)
assert.strictEqual(popup.childNodes.length, 2, '除这两个元素外没有别的文本节点')
assert.ok(!popup.innerHTML.includes('助手回复里的一段话'), '浮层里不复述原文')
assert.strictEqual(popup.querySelector('input').value, '', '输入框默认是空的，不预填原文')
assert.ok(popup.querySelector('.qa-popup-send svg'), '按钮用自绘 SVG 图标')
assert.ok(
  document.getElementById('dsh-quote-ask-popup-hl'),
  '浮层打开时要有自绘的选区高亮（focus 输入框会收掉浏览器原选区，用户就看不出选了哪段）'
)

// 输入框内容超宽时它自己会滚动，那个 scroll 在 capture 阶段会流到 window 的监听上 —— 不能因此关浮层
await act(async () => {
  popup.querySelector('.qa-popup-input').dispatchEvent(new dom.window.Event('scroll'))
  await new Promise((r) => setTimeout(r, 30))
})
assert.ok(document.getElementById('dsh-quote-ask-popup'), '输入框内部滚动不该关掉浮层')

// 滚动：焦点在输入框上时浏览器已经把原选区收掉了（getSelection 变成 collapsed），
// 浮层仍要靠自己留的那份 Range 跟着原文走 —— 不能因为"读不到选区"就关掉
dom.window.getSelection = () => null
await act(async () => {
  document.getElementById('scroll').dispatchEvent(new dom.window.Event('scroll'))
  await new Promise((r) => setTimeout(r, 30))
})
assert.ok(document.getElementById('dsh-quote-ask-popup'), '原选区被浏览器收掉后，滚动仍不该关掉浮层')
assert.ok(document.getElementById('dsh-quote-ask-popup-hl'), '滚动后自绘高亮仍在')

// 但原文被滚出视口就该收起（留着会变成"看不见却还聚焦"的幽灵浮层）
Object.assign(rect, { top: -120, bottom: -100 })
await act(async () => {
  document.getElementById('scroll').dispatchEvent(new dom.window.Event('scroll'))
  await new Promise((r) => setTimeout(r, 30))
})
assert.strictEqual(document.getElementById('dsh-quote-ask-popup'), null, '原文滚出视口后应收起浮层')
Object.assign(rect, { top: 300, bottom: 320 })

// 原文真的从文档里消失（消息重渲染 / 切会话）→ 这时才收起
const stepParent = stepP.parentNode
await act(async () => {
  stepParent.removeChild(stepP)
  document.getElementById('scroll').dispatchEvent(new dom.window.Event('scroll'))
  await new Promise((r) => setTimeout(r, 30))
})
assert.strictEqual(document.getElementById('dsh-quote-ask-popup'), null, '原文从文档里消失后应收起浮层')
assert.strictEqual(document.getElementById('dsh-quote-ask-popup-hl'), null, '高亮层要一起收掉')
await act(async () => {
  stepParent.appendChild(stepP) // 放回去，后面还要用它验重选
})

// 重选一次（上一段验证把浮层收掉了），点图标继续验回车加入
await fireSelection(stepP.firstChild, '助手回复里的一段话')
assert.ok(document.getElementById('dsh-quote-ask-popup-trigger'), '重选后小图标应再次出现')
await act(async () => {
  click(document.getElementById('dsh-quote-ask-popup-trigger'))
})
const popupAgain = document.getElementById('dsh-quote-ask-popup')
assert.ok(popupAgain, '点了图标后输入框应出现')

// 回车 → 加入待发送
const popupInput = popupAgain.querySelector('.qa-popup-input')
popupInput.value = '这段说的是什么？'
await act(async () => {
  popupInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
})
assert.strictEqual(document.getElementById('dsh-quote-ask-popup'), null, '加入后浮层应关闭')
assert.strictEqual(T.store.items(SESSION).length, 1)
assert.strictEqual(T.store.items(SESSION)[0].quoted, '助手回复里的一段话')
assert.strictEqual(T.store.items(SESSION)[0].ask, '这段说的是什么？')
assert.ok(q('.qa-dock'), 'dock 应该跟着出现')
assert.strictEqual(q('.qa-toggle-text').textContent, '这段说的是什么？')

// Esc → 回到小图标，不加入（用户可能只是想先复制）
await fireSelection(stepP.firstChild, '又选了一段')
await act(async () => {
  click(document.getElementById('dsh-quote-ask-popup-trigger'))
})
const popup2 = document.getElementById('dsh-quote-ask-popup')
assert.ok(popup2, '点图标后输入框应出现')
popup2
  .querySelector('.qa-popup-input')
  .dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
assert.strictEqual(document.getElementById('dsh-quote-ask-popup'), null, 'Esc 应关掉输入框')
assert.ok(document.getElementById('dsh-quote-ask-popup-trigger'), 'Esc 后小图标应还在（回到第一段）')
assert.strictEqual(T.store.items(SESSION).length, 1, 'Esc 不该加入条目')

// 连续选多段（把三处不该触发的都锁死：小图标和输入框都不该出）
await fireSelection(userP.firstChild, '用户说的话')
assert.strictEqual(document.getElementById('dsh-quote-ask-popup-trigger'), null, '用户消息里选中不该出小图标')
assert.strictEqual(document.getElementById('dsh-quote-ask-popup'), null, '用户消息里选中不该出输入框')
await fireSelection(thinkP.firstChild, '思考里的字')
assert.strictEqual(document.getElementById('dsh-quote-ask-popup-trigger'), null, '思考过程里选中不该出小图标')
assert.strictEqual(document.getElementById('dsh-quote-ask-popup'), null, '思考过程里选中不该出输入框')
await fireSelection(ed, '输入框里的字')
assert.strictEqual(document.getElementById('dsh-quote-ask-popup-trigger'), null, '输入框里选中不该出小图标')
assert.strictEqual(document.getElementById('dsh-quote-ask-popup'), null, '输入框里选中不该出输入框')

// ---- 8b. 0.2.x 的另外两种 DOM：过程呈现（turn-process）与会话滚动区之外的同名属性 --------
// 0.2.1 把工作过程汇总渲染成独立的 flow item（kind 可能是 turn-process），
// 它和 UI 里其它复用了 assistant-step 属性的地方（消息预览/轨迹）都不该触发追问。

const procP = document.getElementById('procP')
const outsideP = document.getElementById('outsideP')
await fireSelection(procP.firstChild, '过程汇总里的文字')
assert.strictEqual(document.getElementById('dsh-quote-ask-popup-trigger'), null, 'turn-process（过程呈现）里选中不该出小图标')
assert.strictEqual(document.getElementById('dsh-quote-ask-popup'), null, 'turn-process 里选中不该出输入框')
await fireSelection(outsideP.firstChild, '会话滚动区以外的助手文字')
assert.strictEqual(
  document.getElementById('dsh-quote-ask-popup-trigger'),
  null,
  '没有 [data-conversation-scroll] 祖先的 assistant-step 不该出小图标（防轨迹/预览面板误触发）'
)
await fireSelection(stepP.firstChild, '助手回复里的一段话')
assert.ok(document.getElementById('dsh-quote-ask-popup-trigger'), '会话滚动区里的 assistant-step 仍应出小图标')
dom.window.getSelection = () => null
await act(async () => {
  document.dispatchEvent(new dom.window.MouseEvent('pointerup', { bubbles: true }))
  await new Promise((r) => setTimeout(r, 40))
})
assert.strictEqual(document.getElementById('dsh-quote-ask-popup-trigger'), null, '选区没了小图标要收掉')

// ---- 8c. 会话切换：待发送列表按 props.sessionId 隔离（0.2.x dock 的 sessionId 标准 prop）----
await act(async () => {
  T.store.clear(SESSION) // 上一组选区用例可能留下条目，这里从干净状态验隔离
})
await act(async () => {
  T.store.add(SESSION, '会话 A 里选的原文', 'A 的问题')
})
await act(async () => {
  root.render(h('div', null, h(Dock, props)))
})
assert.ok(q('.qa-dock'), '会话 A 有待发送引用时应显示 dock')
await act(async () => {
  root.render(h('div', null, h(Dock, Object.assign({}, props, { sessionId: OTHER }))))
})
assert.strictEqual(q('.qa-dock'), null, '切到没有引用的会话时不显示 dock（不是把 A 的搬过去）')
assert.strictEqual(T.store.items(SESSION).length, 1, '切走不应清掉 A 的待发送列表')
assert.strictEqual(T.store.items(OTHER).length, 0, 'B 会话名下不应出现 A 的条目')
// 在会话 B 里再选一段追问：必须记到 B 名下
await fireSelection(stepP.firstChild, '切到 B 之后选的原文')
assert.ok(document.getElementById('dsh-quote-ask-popup-trigger'), '切会话后小图标应能照常出现')
await act(async () => {
  click(document.getElementById('dsh-quote-ask-popup-trigger'))
})
const popupB = document.getElementById('dsh-quote-ask-popup')
assert.ok(popupB, '点图标后输入框应出现')
const inputB = popupB.querySelector('.qa-popup-input')
inputB.value = 'B 的问题'
await act(async () => {
  inputB.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
})
assert.strictEqual(T.store.items(OTHER).length, 1, '新选的条目应记在当前会话 B')
assert.strictEqual(T.store.items(OTHER)[0].quoted, '切到 B 之后选的原文', 'B 的条目内容正确')
assert.strictEqual(T.store.items(SESSION).length, 1, 'A 的列表不受影响')
// 切回 A：显示的是 A 自己的条目
await act(async () => {
  root.render(h('div', null, h(Dock, props)))
})
assert.strictEqual(q('.qa-toggle-text').textContent, 'A 的问题', '切回 A 显示 A 自己的最新一条')
assert.strictEqual(q('.qa-count').textContent, '1', 'A 只有一条')
dom.window.getSelection = () => null
await act(async () => {
  T.store.clear(SESSION)
  T.store.clear(OTHER)
})

// ---- 9. 卸载 ---------------------------------------------------------------------------

dom.window.getSelection = () => null
await act(async () => {
  root.unmount()
})
for (const c of cleanups) if (typeof c.c === 'function') c.c()
assert.strictEqual(document.getElementById('dsh-quote-ask-style'), null, '卸载后样式应被清掉')
assert.strictEqual(document.getElementById('dsh-quote-ask-popup-style'), null, '卸载后浮层样式应被清掉')

// ---- 10. 0.2.x 客户端标准 provide 通道回归：只有 useInput hook + inputActions，没有 props.input ---
// 依据（0.2.1 桌面客户端运行时，app.asar 内）：
//   · ui-conversation lib/client.js:19709-19724 ctx.uiSession.provide({ hooks:["conversation","input"],
//     props:["inputActions"] }) → dock 组件收到 useInput（SnapshotSelectorHook<InputState>）与 inputActions；
//     0.2.0 完全一致（npm 包同文件同段）。0.1.x 的 props.input 快照已不存在。
//   · ui-conversation lib/client.js:15164-15218 shell.submit 在提交瞬间读 this.projection.clipboardText，
//     而不是提前快照 → 捕获阶段 setDraft 同步写进 Lexical 后，宿主随后提交时读到的是拼好的草稿。
//   · ui-conversation lib/client.js:14554/14672 setDraft 走 editor.update(..., {discrete:true}) 同步提交。

const useSyncExternalStore = React.useSyncExternalStore

// 0.2.x 宿主替身：input state 形状 { draft, attachmentIds, draftRev, phase, occurrences, queue }，
// useInput 是 useSyncExternalStore + selector 的 SnapshotSelectorHook，submit 在调用时读当前草稿。
function makeHost021(init) {
  const host = {
    state: {
      draft: init.draft || '',
      attachmentIds: [],
      draftRev: 0,
      phase: init.phase || 'plain',
      occurrences: [],
      queue: [],
    },
    listeners: new Set(),
    setDraftCalls: 0,
    submitted: null,
  }
  host.actions = {
    setDraft(text) {
      host.setDraftCalls += 1
      host.state = Object.assign({}, host.state, { draft: String(text), draftRev: host.state.draftRev + 1 })
      host.listeners.forEach((fn) => fn())
    },
    submit() {
      host.submitted = host.state.draft
    },
  }
  host.subscribe = (fn) => {
    host.listeners.add(fn)
    return () => host.listeners.delete(fn)
  }
  host.useInput = (selector) => useSyncExternalStore(host.subscribe, () => selector(host.state))
  return host
}

const hostEl = document.createElement('div')
document.body.appendChild(hostEl)
const hostRoot = createRoot(hostEl)
const host = makeHost021({})
// 注意：这里刻意只传 0.2.x 的三个标准 props —— sessionId / useInput / inputActions，不传 props.input。
const hostProps = { sessionId: SESSION, inputActions: host.actions, useInput: host.useInput }
assert.deepStrictEqual(Object.keys(hostProps).sort(), ['inputActions', 'sessionId', 'useInput'], '用例本身不得偷偷带 props.input')

await act(async () => {
  hostRoot.render(h('div', null, h(Dock, hostProps)))
})
assert.strictEqual(hostEl.querySelector('.qa-dock'), null, '没有引用时不渲染')
await act(async () => {
  T.store.add(SESSION, '0.2.x 里选的原文', '0.2.x 的问题')
})
assert.ok(hostEl.querySelector('.qa-dock'), '0.2.x 标准 props 下应渲染 dock')
assert.ok(host.state.draft.includes(T.sentinel), '0.2.x 空草稿 + 有引用时应经 setDraft 加哨兵：' + JSON.stringify(host.state.draft))
const sentinelWrites = host.setDraftCalls
await act(async () => {
  await new Promise((r) => setTimeout(r, 40))
})
assert.strictEqual(host.setDraftCalls, sentinelWrites, '哨兵写入不该反复触发（0.2.x setDraft 同步也没造成死循环）')

// 模拟 0.2.x：宿主把回车提交绑在 Lexical 编辑器命令上，提交时读“实时草稿”。
function hostEnter(ev) {
  if (ev.key !== 'Enter' || ev.shiftKey || ev.isComposing) return
  host.actions.submit()
}
ed.addEventListener('keydown', hostEnter)
await act(async () => {
  // 用户键入正文：0.2.x 里宿主 state 更新 → dock 重新渲染 → live.draft 跟上
  host.actions.setDraft('我的 0.2.x 正文')
})
assert.strictEqual(host.state.draft, '我的 0.2.x 正文', '宿主 state 里应有正文')
await act(async () => {
  ed.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await new Promise((r) => setTimeout(r, 0))
})
ed.removeEventListener('keydown', hostEnter)
assert.ok(
  host.submitted && host.submitted.includes('> 引用1：\n```\n0.2.x 里选的原文\n```'),
  '0.2.x 宿主提交瞬间读到的草稿应已带引用：' + JSON.stringify(host.submitted)
)
assert.ok(host.submitted.endsWith('我的 0.2.x 正文'), '正文保留：' + JSON.stringify(host.submitted))
assert.strictEqual(host.submitted.includes(T.sentinel), false, '发出去的消息里不能残留哨兵')
assert.strictEqual(T.store.items(SESSION).length, 0, '注入后待发送列表清空')

// 0.2.x 的 phase 是提交事务状态（plain/claimed/adjudicating/submitting），不是“agent 是否在跑”。
// 这些非 plain 状态要么是命令 chip 已认领（claimed），要么是提交事务进行中，注入会被宿主忽略/搅乱，
// 所以插件应当不注入、把引用留到下一次空闲发送；0.1.x 的 queue/steer 同理保留原行为。
ed.addEventListener('keydown', hostEnter)
for (const phase of ['claimed', 'adjudicating', 'submitting', 'queue', 'steer']) {
  await act(async () => {
    T.store.add(SESSION, 'phase=' + phase + ' 的原文', '先别注入')
  })
  const busy = makeHost021({ phase })
  await act(async () => {
    hostRoot.render(h('div', null, h(Dock, { sessionId: SESSION, inputActions: busy.actions, useInput: busy.useInput })))
  })
  busy.submitted = null
  busy.setDraftCalls = 0
  await act(async () => {
    ed.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await new Promise((r) => setTimeout(r, 0))
  })
  assert.ok(!String(busy.submitted || '').includes('> 引用1：'), `phase=${phase} 时不该注入引用，实际：` + JSON.stringify(busy.submitted))
  assert.strictEqual(T.store.items(SESSION).length, 1, `phase=${phase} 时引用必须留着（不能静默丢）`)
  assert.strictEqual(busy.setDraftCalls, 0, `phase=${phase} 时也不该写哨兵`)
  await act(async () => {
    T.store.clear(SESSION)
  })
}
ed.removeEventListener('keydown', hostEnter)
await act(async () => {
  hostRoot.unmount()
})
hostEl.remove()

// 0.1.x 兜底：没有 useInput、也没有 0.2.x 的 input state，只有 props.input 快照时仍要能注入。
const legacyEl = document.createElement('div')
document.body.appendChild(legacyEl)
const legacyRoot = createRoot(legacyEl)
const legacyHost = makeHost021({})
const legacyActions = legacyHost.actions
await act(async () => {
  T.store.add(SESSION, '0.1.x 兼容原文', '旧版问题')
})
await act(async () => {
  legacyRoot.render(h('div', null, h(Dock, { sessionId: SESSION, inputActions: legacyActions, input: { draft: '旧版正文', phase: 'plain' } })))
})
assert.ok(legacyEl.querySelector('.qa-dock'), '旧版 props.input 兜底仍应渲染')
function legacyEnter(ev) {
  if (ev.key !== 'Enter' || ev.shiftKey || ev.isComposing) return
  legacyActions.submit()
}
ed.addEventListener('keydown', legacyEnter)
await act(async () => {
  ed.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await new Promise((r) => setTimeout(r, 0))
})
ed.removeEventListener('keydown', legacyEnter)
assert.ok(
  String(legacyHost.submitted || '').includes('> 引用1：\n```\n0.1.x 兼容原文\n```'),
  '只有 props.input 的旧通道也要能注入：' + JSON.stringify(legacyHost.submitted)
)
assert.ok(String(legacyHost.submitted || '').endsWith('旧版正文'), '旧通道正文保留')
await act(async () => {
  T.store.clear(SESSION)
  legacyRoot.unmount()
})
legacyEl.remove()

// ---- 11. 检查更新：版本常量 / SemVer / Gitee 数据挑选 / 网络 / 缓存 / updateStore -----------

const pkg = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'package.json'), 'utf8'))
const U = T.updateCheck
const CACHE_KEY = T.UPDATE_CACHE_KEY
const CACHE_TTL = T.UPDATE_CACHE_TTL
const REPO_WEB = 'https://gitee.com/xplugins/dsh-quote-ask'
const RELEASES_URL = 'https://gitee.com/api/v5/repos/xplugins/dsh-quote-ask/releases?per_page=100'
const TAGS_URL = 'https://gitee.com/api/v5/repos/xplugins/dsh-quote-ask/tags?per_page=100'
const clearUpdateCache = () => dom.window.localStorage.removeItem(CACHE_KEY)

assert.ok(U && typeof U.parseVersion === 'function', '应导出 updateCheck 核心逻辑')
assert.ok(T.updateStore && typeof T.updateStore.getSnapshot === 'function', '应导出 updateStore')
assert.strictEqual(T.PLUGIN_VERSION, pkg.version, 'PLUGIN_VERSION 必须等于 package.json 的 version')
assert.strictEqual(CACHE_KEY, 'dsh-quote-ask:update-check:v1', '缓存 key 固定')
assert.strictEqual(CACHE_TTL, 24 * 60 * 60 * 1000, '缓存 TTL 是 24 小时')

// 11a. parseVersion / compareVersions
assert.deepStrictEqual(U.parseVersion('v0.2.0'), { major: 0, minor:2, patch: 0, pre: '' })
assert.deepStrictEqual(U.parseVersion('0.2.0'), { major: 0, minor: 2, patch: 0, pre: '' }, 'v 可省略')
assert.deepStrictEqual(U.parseVersion('V1.2.3'), { major: 1, minor: 2, patch: 3, pre: '' }, '大写 V 也接受')
assert.deepStrictEqual(U.parseVersion('  v1.2.3  '), { major: 1, minor: 2, patch: 3, pre: '' })
assert.deepStrictEqual(U.parseVersion('v1.2.3-beta.1'), { major: 1, minor: 2, patch: 3, pre: 'beta.1' })
assert.deepStrictEqual(U.parseVersion('1.2.3-rc.1+20260101'), { major: 1, minor: 2, patch: 3, pre: 'rc.1' }, '忽略 +build')
assert.deepStrictEqual(U.parseVersion('v0.2.0+abc'), { major: 0, minor: 2, patch: 0, pre: '' }, '忽略 +build')
assert.deepStrictEqual(U.parseVersion('v0.10.0'), { major: 0, minor: 10, patch: 0, pre: '' })
for (const bad of ['latest', 'test', 'v1.2', '1.2', 'v1.2.3.4', 'v01.2.3', 'v1.2.x', 'v1.2.3-', 'v1.2.3-01', '', '   ', null, undefined, 123]) {
  assert.strictEqual(U.parseVersion(bad), null, '非法版本应返回 null：' + JSON.stringify(bad))
}

const cmp = U.compareVersions
assert.strictEqual(cmp('0.1.0', '0.2.0'), -1)
assert.strictEqual(cmp('0.2.0', '0.1.0'), 1)
assert.strictEqual(cmp('v0.2.0', '0.2.0'), 0, 'v 前缀不影响比较')
assert.strictEqual(cmp('0.9.0', '0.10.0'), -1, 'minor 按数值比（不是字符串比）')
assert.strictEqual(cmp('1.0.0-alpha', '1.0.0'), -1, '预发布 < 正式')
assert.strictEqual(cmp('1.0.0', '1.0.0-rc.1'), 1)
assert.strictEqual(cmp('1.0.0-alpha', '1.0.0-alpha.1'), -1, '标识符多者优先级高')
assert.strictEqual(cmp('1.0.0-alpha.1', '1.0.0-alpha.beta'), -1, '数字标识符 < 字母数字标识符')
assert.strictEqual(cmp('1.0.0-beta.2', '1.0.0-beta.11'), -1, '纯数字标识符按数值比')
assert.strictEqual(cmp('1.0.0-rc.1', '1.0.0-beta.11'), 1, '字母标识符按 ASCII 比')
assert.strictEqual(cmp(U.parseVersion('0.2.0'), 'v0.2.0'), 0, '入参可为已解析对象')
assert.strictEqual(cmp('not-a-version', '0.1.0'), 0, '无效入参不抛异常')

// 11b. pickLatestRelease / pickLatestTag
const releases = [
  { tag_name: 'latest', name: '不是版本', prerelease: false },
  { tag_name: 'v0.9.0', name: '旧版', prerelease: false },
  { tag_name: 'v0.10.0', name: '新版', prerelease: false },
  { tag_name: 'v1.0.0-beta.1', name: '预发布标记', prerelease: true },
  { tag_name: 'v2.0.0-rc.1', name: '正式标记但 tag 是预发布', prerelease: false },
  { tag_name: 'test', name: '非法', prerelease: false },
  { tag_name: 'v1.2', name: '两段', prerelease: false },
]
assert.deepStrictEqual(U.pickLatestRelease(releases, '0.1.0'), {
  version: '0.10.0',
  tag: 'v0.10.0',
  name: '新版',
  url: REPO_WEB + '/releases/tag/v0.10.0',
}, '当前为正式版：跳过 prerelease / 预发布 tag / 非法 tag，取 semver 最高（0.10.0 > 0.9.0）')
// 当前本身是预发布版时，预发布 tag 才参与比较；但 prerelease === true 仍跳过
assert.deepStrictEqual(U.pickLatestRelease([
  { tag_name: 'v1.0.0-beta.1', name: '被标记预发布', prerelease: true },
  { tag_name: 'v0.5.0', name: '正式', prerelease: false },
  { tag_name: 'v1.0.0-beta.2', name: '预发布2', prerelease: false },
], '1.0.0-beta.1'), {
  version: '1.0.0-beta.2',
  tag: 'v1.0.0-beta.2',
  name: '预发布2',
  url: REPO_WEB + '/releases/tag/v1.0.0-beta.2',
})
assert.strictEqual(U.pickLatestRelease([
  { tag_name: 'v1.0.0-beta.1', name: 'a', prerelease: false },
  { tag_name: 'v1.0.0', name: 'b', prerelease: true },
], '0.1.0'), null, '只有预发布 / 被标记 prerelease 时没有可用 release')
assert.strictEqual(U.pickLatestRelease(null, '0.1.0'), null)
assert.strictEqual(U.pickLatestRelease([], '0.1.0'), null)

const tags = [
  { name: 'latest', message: '', commit: { sha: 'a', date: '2026-01-01' } },
  { name: 'v0.9.0', message: '0.9', commit: { sha: 'b', date: '2026-01-02' } },
  { name: 'v0.10.0', message: '0.10', commit: { sha: 'c', date: '2026-01-03' } },
  { name: 'v1.0.0-beta.1', message: 'beta', commit: { sha: 'd', date: '2026-01-04' } },
  { name: 'v1.2', message: 'bad', commit: { sha: 'e', date: '2026-01-05' } },
]
assert.deepStrictEqual(U.pickLatestTag(tags, '0.1.0'), {
  version: '0.10.0',
  tag: 'v0.10.0',
  name: '',
  url: REPO_WEB + '/tree/v0.10.0',
}, 'tags 回退：同样的过滤，取最高，name 为空串')
assert.deepStrictEqual(U.pickLatestTag(tags, '0.10.0-beta.1'), {
  version: '1.0.0-beta.1',
  tag: 'v1.0.0-beta.1',
  name: '',
  url: REPO_WEB + '/tree/v1.0.0-beta.1',
}, '当前是预发布版时，预发布 tag 参与比较')
assert.strictEqual(U.pickLatestTag([{ name: 'v1.0.0-beta.1', message: '', commit: {} }], '0.1.0'), null)
assert.strictEqual(U.pickLatestTag(null, '0.1.0'), null)

// 11c. checkForUpdate：mock fetchImpl
function mockFetch(handler) {
  const calls = []
  const f = (url, init) => {
    calls.push({ url, init })
    const r = handler(url, init, calls.length)
    return typeof r === 'function' ? r(url, init) : Promise.resolve(r)
  }
  f.calls = calls
  return f
}
const jsonRes = (data) => ({ ok: true, status: 200, json: () => Promise.resolve(data) })

// releases 有新版
const fNew = mockFetch((url) => {
  if (url === RELEASES_URL) {
    return jsonRes([
      { tag_name: 'v0.1.5', name: '旧', prerelease: false },
      { tag_name: 'v0.2.0', name: '0.2.0 更新', prerelease: false },
      { tag_name: 'v0.3.0-beta.1', name: '预发布', prerelease: true },
    ])
  }
  throw new Error('不该请求 ' + url)
})
const resNew = await U.checkForUpdate({ current: '0.1.0', fetchImpl: fNew, now: () => 1700000000000 })
assert.deepStrictEqual(resNew, {
  status: 'update-available',
  current: '0.1.0',
  latestVersion: '0.2.0',
  latestTag: 'v0.2.0',
  releaseName: '0.2.0 更新',
  url: REPO_WEB + '/releases/tag/v0.2.0',
  checkedAt: 1700000000000,
})
assert.strictEqual(fNew.calls.length, 1, 'releases 有结果时不该再请求 tags')
assert.strictEqual(fNew.calls[0].url, RELEASES_URL)
assert.deepStrictEqual(fNew.calls[0].init.headers, { accept: 'application/json' }, '请求要带 accept: application/json')

// 本地已是最新
const fSame = mockFetch((url) =>
  url === RELEASES_URL ? jsonRes([{ tag_name: 'v0.2.0', name: '当前版', prerelease: false }]) : jsonRes([])
)
const resSame = await U.checkForUpdate({ current: '0.2.0', fetchImpl: fSame, now: () => 10 })
assert.strictEqual(resSame.status, 'up-to-date')
assert.strictEqual(resSame.latestVersion, '0.2.0')
assert.strictEqual(resSame.checkedAt, 10)

// 本地版本更高 → 也是 up-to-date
const fOlder = mockFetch((url) =>
  url === RELEASES_URL ? jsonRes([{ tag_name: 'v0.1.0', name: '旧版', prerelease: false }]) : jsonRes([])
)
assert.strictEqual((await U.checkForUpdate({ current: '0.2.0', fetchImpl: fOlder, now: 11 })).status, 'up-to-date')

// releases 不可用（空 / 只有预发布）→ 回退 tags
const fTags = mockFetch((url) => {
  if (url === RELEASES_URL) return jsonRes([{ tag_name: 'v9.9.9-beta.1', name: '预发布', prerelease: true }])
  if (url === TAGS_URL) return jsonRes([{ name: 'v0.2.0', message: '', commit: { sha: 'x', date: '2026-01-01' } }])
  throw new Error('意外 URL ' + url)
})
const resTags = await U.checkForUpdate({ current: '0.1.0', fetchImpl: fTags, now: () => 42 })
assert.deepStrictEqual(resTags, {
  status: 'update-available',
  current: '0.1.0',
  latestVersion: '0.2.0',
  latestTag: 'v0.2.0',
  releaseName: '',
  url: REPO_WEB + '/tree/v0.2.0',
  checkedAt: 42,
}, 'releases 没有可用项时应回退 tags')
assert.deepStrictEqual(fTags.calls.map((c) => c.url), [RELEASES_URL, TAGS_URL], '先 releases 后 tags')
assert.deepStrictEqual(fTags.calls[1].init.headers, { accept: 'application/json' })

// 都没有可用版本 → no-release
const fNone = mockFetch((url) => jsonRes(url === RELEASES_URL ? [] : []))
const resNone = await U.checkForUpdate({ current: '0.1.0', fetchImpl: fNone, now: 99 })
assert.strictEqual(resNone.status, 'no-release')
assert.strictEqual(resNone.current, '0.1.0')
assert.strictEqual(resNone.checkedAt, 99)
assert.strictEqual(fNone.calls.length, 2)

// 失败：reject / 同步抛错 / 非 2xx / 坏 JSON / fetch 缺失 → 一律 error 结果，不抛异常
const errReject = await U.checkForUpdate({ current: '0.1.0', fetchImpl: () => Promise.reject(new Error('offline')), now: 5 })
assert.strictEqual(errReject.status, 'error')
assert.strictEqual(errReject.current, '0.1.0')
assert.strictEqual(errReject.checkedAt, 5)
assert.strictEqual(typeof errReject.error, 'string')
assert.ok(errReject.error.length > 0 && errReject.error.includes('offline'), '错误原因应简短可读：' + errReject.error)
const errThrow = await U.checkForUpdate({ current: '0.1.0', fetchImpl: () => { throw new Error('boom') }, now: 5 })
assert.strictEqual(errThrow.status, 'error')
const errHttp = await U.checkForUpdate({
  current: '0.1.0',
  fetchImpl: () => Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve([]) }),
  now: 5,
})
assert.strictEqual(errHttp.status, 'error')
assert.ok(errHttp.error.includes('500'), 'HTTP 错误应带状态码：' + errHttp.error)
const errHttpStatusOnly = await U.checkForUpdate({
  current: '0.1.0',
  fetchImpl: () => Promise.resolve({ status: 404, json: () => Promise.resolve([]) }),
  now: 5,
})
assert.strictEqual(errHttpStatusOnly.status, 'error', '没有 ok 字段但 status 非 2xx 也算失败')
const errBadJson = await U.checkForUpdate({
  current: '0.1.0',
  fetchImpl: () => Promise.resolve({ ok: true, status: 200, json: () => Promise.reject(new SyntaxError('bad json')) }),
  now: 5,
})
assert.strictEqual(errBadJson.status, 'error')
const errNonArray = await U.checkForUpdate({
  current: '0.1.0',
  fetchImpl: () => Promise.resolve(jsonRes({ message: 'not an array' })),
  now: 5,
})
assert.strictEqual(errNonArray.status, 'error', '返回不是数组也算坏响应')
// tags 请求失败同样 error
const fTagsFail = mockFetch((url) =>
  url === RELEASES_URL ? jsonRes([]) : Promise.resolve({ ok: false, status: 503, json: () => Promise.resolve([]) })
)
assert.strictEqual((await U.checkForUpdate({ current: '0.1.0', fetchImpl: fTagsFail, now: 5 })).status, 'error')

// 11d. updateStore / 缓存：先清干净，并确认没有 window.fetch 时 apply 触发的 auto 不会发请求
clearUpdateCache()
const savedFetch = dom.window.fetch
delete dom.window.fetch
assert.strictEqual(dom.window.fetch, undefined, 'jsdom 默认没有 window.fetch')

try {
  const idleSnap = T.updateStore.getSnapshot()
  assert.deepStrictEqual(idleSnap, { phase: 'idle', result: null }, '无缓存且没有 fetch 时保持 idle')
  const noFetchRes = await T.updateStore.auto()
  assert.strictEqual(noFetchRes, null)
  assert.strictEqual(T.updateStore.getSnapshot(), idleSnap, '无变化时保持同一快照引用')
  const noFetchRes2 = await T.updateStore.auto({ fetchImpl: null })
  assert.strictEqual(T.updateStore.getSnapshot(), idleSnap, 'opts.fetchImpl 为空且无 window.fetch 时仍保持 idle')

  // 订阅通知
  const seen = []
  const unsub = T.updateStore.subscribe(() => seen.push(T.updateStore.getSnapshot()))

  // 强制刷新：先进 checking 再 done，成功结果写缓存
  const T0 = 1800000000000
  const fFlow = mockFetch((url) =>
    url === RELEASES_URL ? jsonRes([{ tag_name: 'v0.2.0', name: '更新', prerelease: false }]) : jsonRes([])
  )
  seen.length = 0
  const pFlow = T.updateStore.refresh({ fetchImpl: fFlow, now: T0 })
  const checkingSnap = T.updateStore.getSnapshot()
  assert.strictEqual(checkingSnap.phase, 'checking', 'refresh 应同步先进入 checking')
  assert.strictEqual(checkingSnap.result, null)
  const flowResult = await pFlow
  assert.strictEqual(flowResult.status, 'update-available')
  const doneSnap = T.updateStore.getSnapshot()
  assert.strictEqual(doneSnap.phase, 'done')
  assert.strictEqual(doneSnap.result, flowResult)
  assert.deepStrictEqual(seen.map((s) => s.phase), ['checking', 'done'], '订阅者应依次收到 checking → done')
  assert.strictEqual(seen[0], checkingSnap, 'checking 快照引用不变')
  assert.strictEqual(seen[1], doneSnap)
  const cachedRaw = dom.window.localStorage.getItem(CACHE_KEY)
  assert.ok(cachedRaw, '成功结果要写入缓存')
  const cached1 = JSON.parse(cachedRaw)
  assert.strictEqual(cached1.status, 'update-available')
  assert.strictEqual(cached1.latestVersion, '0.2.0')
  assert.strictEqual(cached1.checkedAt, T0)

  // TTL 内 auto：直接用缓存，不发请求
  const fShouldNotCall = mockFetch(() => { throw new Error('TTL 内不该发请求') })
  const autoCached = await T.updateStore.auto({ fetchImpl: fShouldNotCall, now: T0 + CACHE_TTL })
  assert.strictEqual(fShouldNotCall.calls.length, 0, '缓存未过期时 auto 不该发请求')
  assert.strictEqual(autoCached.latestVersion, '0.2.0')
  assert.strictEqual(T.updateStore.getSnapshot().phase, 'done')
  assert.strictEqual(T.updateStore.getSnapshot().result.checkedAt, T0)

  // 过期后 auto：重新请求并覆盖缓存
  const fExpired = mockFetch((url) =>
    url === RELEASES_URL ? jsonRes([{ tag_name: 'v0.3.0', name: '更新3', prerelease: false }]) : jsonRes([])
  )
  await T.updateStore.auto({ fetchImpl: fExpired, now: T0 + CACHE_TTL + 1 })
  assert.strictEqual(fExpired.calls.length, 1, '缓存过期后应重新检查')
  assert.strictEqual(T.updateStore.getSnapshot().result.latestVersion, '0.3.0')
  assert.strictEqual(JSON.parse(dom.window.localStorage.getItem(CACHE_KEY)).latestVersion, '0.3.0')

  // refresh 忽略缓存（即便缓存还在 TTL 内也强制请求）
  const T1 = T0 + CACHE_TTL + 2
  const fForce = mockFetch((url) =>
    url === RELEASES_URL ? jsonRes([{ tag_name: 'v0.4.0', name: '更新4', prerelease: false }]) : jsonRes([])
  )
  await T.updateStore.refresh({ fetchImpl: fForce, now: T1 })
  assert.strictEqual(fForce.calls.length, 1, 'refresh 必须忽略缓存')
  assert.strictEqual(T.updateStore.getSnapshot().result.latestVersion, '0.4.0')
  assert.strictEqual(JSON.parse(dom.window.localStorage.getItem(CACHE_KEY)).checkedAt, T1)

  // 错误不写缓存：refresh 失败后缓存里仍是上一次成功结果
  const fFail = mockFetch(() => Promise.reject(new Error('offline')))
  await T.updateStore.refresh({ fetchImpl: fFail, now: T1 + 1 })
  const errSnap = T.updateStore.getSnapshot()
  assert.strictEqual(errSnap.phase, 'done')
  assert.strictEqual(errSnap.result.status, 'error')
  assert.strictEqual(JSON.parse(dom.window.localStorage.getItem(CACHE_KEY)).status, 'update-available', '失败结果不能覆盖缓存')
  // 缓存为空时失败也不写入
  clearUpdateCache()
  const fFail2 = mockFetch(() => Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve([]) }))
  await T.updateStore.refresh({ fetchImpl: fFail2, now: T1 + 2 })
  assert.strictEqual(T.updateStore.getSnapshot().result.status, 'error')
  assert.strictEqual(dom.window.localStorage.getItem(CACHE_KEY), null, '错误结果绝不缓存')

  // 损坏 / 过期 / error 形状的缓存都要容忍（当作没有缓存，重新请求）
  for (const bad of [
    '{not-json',
    'null',
    '"string"',
    '{}',
    JSON.stringify({ status: 'error', current: '0.1.0', error: 'x', checkedAt: T1 }),
    JSON.stringify({ status: 'update-available', current: '0.1.0', latestVersion: '9.9.9', latestTag: 'v9.9.9', releaseName: '', url: '', checkedAt: 0 }),
  ]) {
    dom.window.localStorage.setItem(CACHE_KEY, bad)
    const fBad = mockFetch((url) =>
      url === RELEASES_URL ? jsonRes([{ tag_name: 'v0.5.0', name: '更新5', prerelease: false }]) : jsonRes([])
    )
    await T.updateStore.auto({ fetchImpl: fBad, now: T1 + 3 })
    assert.strictEqual(fBad.calls.length, 1, '坏/过期缓存应被忽略并重查：' + bad)
    assert.strictEqual(T.updateStore.getSnapshot().result.latestVersion, '0.5.0')
  }

  // 并发 / 乱序：只取最新一次触发的结果
  clearUpdateCache()
  function deferred() {
    let resolve, reject
    const promise = new Promise((res, rej) => { resolve = res; reject = rej })
    return { promise, resolve, reject }
  }
  const pend = []
  const fRace = mockFetch(() => {
    const d = deferred()
    pend.push(d)
    return d.promise
  })
  const pOld = T.updateStore.refresh({ fetchImpl: fRace, now: T1 + 10 })
  const pNew = T.updateStore.refresh({ fetchImpl: fRace, now: T1 + 11 })
  assert.strictEqual(pend.length, 2, '两次触发各发一次请求')
  assert.strictEqual(T.updateStore.getSnapshot().phase, 'checking')
  // 新的先回
  pend[1].resolve(jsonRes([{ tag_name: 'v0.7.0', name: '新', prerelease: false }]))
  await pNew
  assert.strictEqual(T.updateStore.getSnapshot().phase, 'done')
  assert.strictEqual(T.updateStore.getSnapshot().result.latestVersion, '0.7.0')
  assert.strictEqual(JSON.parse(dom.window.localStorage.getItem(CACHE_KEY)).latestVersion, '0.7.0')
  // 旧的后回 → 不得覆盖
  pend[0].resolve(jsonRes([{ tag_name: 'v0.6.0', name: '旧', prerelease: false }]))
  await pOld
  assert.strictEqual(T.updateStore.getSnapshot().phase, 'done')
  assert.strictEqual(T.updateStore.getSnapshot().result.latestVersion, '0.7.0', '旧响应不得覆盖新状态')
  assert.strictEqual(JSON.parse(dom.window.localStorage.getItem(CACHE_KEY)).latestVersion, '0.7.0', '缓存也只写最新一次的结果')

  // 旧先回：也不发布，状态保持 checking，直到最新一次回来
  const pOld2 = T.updateStore.refresh({ fetchImpl: fRace, now: T1 + 20 })
  const pNew2 = T.updateStore.refresh({ fetchImpl: fRace, now: T1 + 21 })
  assert.strictEqual(pend.length, 4)
  pend[2].resolve(jsonRes([{ tag_name: 'v0.8.0', name: '旧2', prerelease: false }]))
  await pOld2
  assert.strictEqual(T.updateStore.getSnapshot().phase, 'checking', '旧响应先回时不应发布 done')
  assert.strictEqual(T.updateStore.getSnapshot().result, null)
  pend[3].resolve(jsonRes([{ tag_name: 'v0.9.0', name: '新2', prerelease: false }]))
  await pNew2
  assert.strictEqual(T.updateStore.getSnapshot().phase, 'done')
  assert.strictEqual(T.updateStore.getSnapshot().result.latestVersion, '0.9.0')
  assert.strictEqual(JSON.parse(dom.window.localStorage.getItem(CACHE_KEY)).latestVersion, '0.9.0')

  // 缓存命中会作废在途的旧请求
  const pend5 = T.updateStore.refresh({ fetchImpl: fRace, now: T1 + 30 })
  assert.strictEqual(pend.length, 5)
  const cachedSnap = await T.updateStore.auto({ fetchImpl: fRace, now: T1 + 31 })
  assert.strictEqual(cachedSnap.latestVersion, '0.9.0')
  assert.strictEqual(T.updateStore.getSnapshot().phase, 'done')
  assert.strictEqual(T.updateStore.getSnapshot().result.latestVersion, '0.9.0')
  pend[4].resolve(jsonRes([{ tag_name: 'v9.9.9', name: '旧的在途', prerelease: false }]))
  await pend5
  assert.strictEqual(T.updateStore.getSnapshot().result.latestVersion, '0.9.0', '在途旧响应不得覆盖缓存命中的状态')

  unsub()
} finally {
  if (savedFetch !== undefined) dom.window.fetch = savedFetch
  clearUpdateCache()
}

// ---- 12. 设置页 SettingsSection：版本常显 + 各状态文案/链接 + 手动「检查更新」按钮 ------------
//
// updateStore 是模块单例：进这组前先拍回 idle 并清缓存，走完（finally）再拍回去；
// window.fetch 用完立刻恢复，绝不让这组测试发真实网络，也不污染其它断言。

const SettingsSection = registered['settings.section'][0].Comp
const setRootEl = document.createElement('div')
document.body.appendChild(setRootEl)
const setRoot = createRoot(setRootEl)
const setStatus = () => setRootEl.querySelector('.qa-set-status')
const setBtn = () => setRootEl.querySelector('.qa-set-btn')
const setLink = () => setRootEl.querySelector('.qa-set-link')
const stateOf = () => (setStatus() ? setStatus().getAttribute('data-qa-status') : null)

T.updateStoreReset()
clearUpdateCache()
await act(async () => {
  setRoot.render(h('div', null, h(SettingsSection, {})))
})

// 版本号一眼可见（这一页的核心信息）
const verEl = setRootEl.querySelector('.qa-set-ver')
assert.ok(verEl, '设置页要有版本号元素')
assert.ok(verEl.textContent.includes(T.PLUGIN_VERSION), '显示当前插件版本：' + verEl.textContent)
// idle：中性初始态，按钮可用、不忙
assert.strictEqual(stateOf(), 'idle')
assert.ok(setStatus().textContent.includes('尚未检查更新'), 'idle 文案：' + setStatus().textContent)
assert.strictEqual(setStatus().getAttribute('aria-live'), 'polite', '状态区要 aria-live=polite')
assert.strictEqual(setBtn().getAttribute('type'), 'button')
assert.strictEqual(setBtn().disabled, false, 'idle 时按钮可点')
assert.strictEqual(setBtn().getAttribute('aria-busy'), null, '非检查中不应有 aria-busy')
assert.strictEqual(setLink(), null, 'idle 没有链接')

// 点「检查更新」→ 真实 refresh。fetch 全部用「挂起、由测试放行」的替身：
// 点击后的 checking 态才观测得到，放行也都在 act 里做，链条里的 store 更新才都被 React 记账。
const fetchCalls = []
function holdFetch() {
  const pending = []
  const stub = (url) => {
    fetchCalls.push(String(url))
    return new Promise((res) => { pending.push(res) })
  }
  stub.go = (response) => {
    const list = pending.splice(0)
    for (const r of list) r(response)
  }
  return stub
}
const sendJson = (arr) => ({ ok: true, status: 200, json: () => Promise.resolve(arr) })
const settle = () => new Promise((r) => setTimeout(r, 0))

try {
  // update-available：releases 里有 v0.2.0
  const fNew = holdFetch()
  dom.window.fetch = fNew
  await act(async () => {
    click(setBtn())
  })
  assert.strictEqual(stateOf(), 'checking', '点击后应进入 checking')
  assert.ok(setStatus().textContent.includes('正在检查更新'), 'checking 文案：' + setStatus().textContent)
  assert.strictEqual(setBtn().disabled, true, 'checking 期间按钮禁用')
  assert.strictEqual(setBtn().getAttribute('aria-busy'), 'true', 'checking 期间按钮应 aria-busy')

  await act(async () => {
    fNew.go(sendJson([{ tag_name: 'v0.2.0', name: '0.2.0', prerelease: false }]))
    await settle()
  })
  assert.strictEqual(stateOf(), 'update-available')
  assert.ok(setStatus().textContent.includes('发现新版本'), 'update-available 文案：' + setStatus().textContent)
  assert.ok(setStatus().textContent.includes('0.2.0'), '要显示新版本号：' + setStatus().textContent)
  const link = setLink()
  assert.ok(link, 'update-available 要带可点的链接')
  assert.strictEqual(link.getAttribute('href'), REPO_WEB + '/releases/tag/v0.2.0')
  assert.strictEqual(link.getAttribute('target'), '_blank')
  assert.strictEqual(link.getAttribute('rel'), 'noopener noreferrer')
  assert.strictEqual(setBtn().disabled, false, '检查完按钮恢复可用')
  assert.strictEqual(setBtn().getAttribute('aria-busy'), null, '检查完不再 aria-busy')
  assert.deepStrictEqual(fetchCalls, [RELEASES_URL], '点一次按钮只发一次请求，走 releases 接口')
  assert.ok(dom.window.localStorage.getItem(CACHE_KEY), '手动检查成功的结果写缓存')

  // up-to-date：远端只有当前版本（releases 有结果，不会再请求 tags）
  const fSame = holdFetch()
  dom.window.fetch = fSame
  await act(async () => {
    click(setBtn())
  })
  await act(async () => {
    fSame.go(sendJson([{ tag_name: 'v0.1.0', name: 'x', prerelease: false }]))
    await settle()
  })
  assert.strictEqual(stateOf(), 'up-to-date')
  assert.ok(setStatus().textContent.includes('已是最新版本'), 'up-to-date 文案：' + setStatus().textContent)
  assert.ok(setStatus().textContent.includes('0.1.0'), 'up-to-date 顺带显示当前版号：' + setStatus().textContent)
  assert.strictEqual(setLink(), null, 'up-to-date 没有链接')
  assert.strictEqual(setBtn().disabled, false)

  // no-release：releases 空 → 回退 tags 也空
  const fNone = holdFetch()
  dom.window.fetch = fNone
  await act(async () => {
    click(setBtn())
  })
  await act(async () => {
    fNone.go(sendJson([])) // releases 为空
    await settle()
  })
  assert.strictEqual(stateOf(), 'checking', 'releases 空时还在等 tags')
  await act(async () => {
    fNone.go(sendJson([])) // tags 也为空
    await settle()
  })
  assert.strictEqual(stateOf(), 'no-release')
  assert.ok(setStatus().textContent.includes('暂无发布版本'), 'no-release 文案：' + setStatus().textContent)
  assert.strictEqual(setLink(), null, 'no-release 没有链接')

  // error：显示简短原因，按钮仍可点（重试就是再点一次）
  let failNow = null
  dom.window.fetch = () => new Promise((res, rej) => { failNow = rej })
  await act(async () => {
    click(setBtn())
  })
  await act(async () => {
    failNow(new Error('offline-ish'))
    await settle()
  })
  assert.strictEqual(stateOf(), 'error')
  assert.ok(setStatus().textContent.includes('检查更新失败'), 'error 文案：' + setStatus().textContent)
  assert.ok(setStatus().textContent.includes('offline-ish'), 'error 要显示简短原因：' + setStatus().textContent)
  assert.strictEqual(setBtn().disabled, false, '失败后按钮仍可点（重试）')
} finally {
  await act(async () => {
    setRoot.unmount()
  })
  delete dom.window.fetch
  clearUpdateCache()
  T.updateStoreReset()
  setRootEl.remove()
}

console.log(
  '✅ quote-ask client 冒烟测试全部通过（18 组：Markdown 格式 / store 隔离 / 槽位注册（dock+设置页）/ 折叠条 / 展开删改 / 原地改追问 / 发送注入 / 回车捕获 / 按钮捕获 / busy 不丢 / 一行浮层+选区高亮+滚动不误关 / 0.2.x 过程与滚动区外不触发 / 会话切换隔离 / 0.2.x 标准 provide 通道 / 0.1.x props.input 兜底 / 卸载 / 检查更新核心逻辑 / 设置页：版本+更新检查 UI）'
)
