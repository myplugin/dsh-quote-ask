// 视觉预览：用真 React + jsdom 渲染真组件，套上 dsh 的真实主题变量，输出浅/深两个静态 HTML。
// 目的：装进 dsh 之前，肉眼确认三样东西在深浅两套主题下的样子 ——
//   · 选中文字时浮出的一行条（input + 按钮）
//   · 待发送条折叠态（最新追问 + 数量）
//   · 待发送条展开态（全部条目 + 删除 + 全部清空）
// 跑法：QUOTEASK_TEST_DEPS=<dir> node test/preview.mjs  →  test/preview-light.html / preview-dark.html
import path from 'node:path'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const DEPS = process.env.QUOTEASK_TEST_DEPS || path.join(process.env.LOCALAPPDATA || '', 'Temp', 'quoteask-react')
const req = createRequire(path.join(DEPS, 'package.json'))
const React = req('react')
const { createRoot } = req('react-dom/client')
const { JSDOM } = req('jsdom')
const act = React.act
const h = React.createElement

const SESSION = 'sess-preview'

const dom = new JSDOM(
  `<!doctype html><html lang="zh-CN"><body>
     <div data-conversation-scroll id="scroll">
       <div data-chat-flow-kind="assistant-step" id="step1"><p id="p1">Agent 跑完一轮后，把结论写在这里：服务已经重启，三个容器都起来了。</p></div>
     </div>
     <div id="root"></div>
     <div id="root2"></div>
   </body></html>`,
  { url: 'http://127.0.0.1:3080/', pretendToBeVisual: true }
)
globalThis.window = dom.window
globalThis.document = dom.window.document
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
globalThis.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window)
globalThis.cancelAnimationFrame = dom.window.cancelAnimationFrame.bind(dom.window)
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let bundle = null
dom.window.__ModuleLoader__ = { load(opts) { bundle = opts } }
await import(pathToFileURL(path.join(import.meta.dirname, '..', 'src', 'client.js')).href)
const mod = bundle.factory((name) => (name === 'react' ? React : req(name)))
const T = mod.__test

const registered = {}
mod.apply({
  slots: {
    inject(name, cb) { registered[name] = cb() },
    register(meta, Comp) { return { meta, Comp } },
  },
  effect(fn) { const c = fn(); return () => c && c() },
})
const Dock = registered['conversation.input.dock'].Comp

// ---- 造状态 -----------------------------------------------------------------------

T.store.add(SESSION, '服务已经重启，三个容器都起来了。', '容器重启后飞书通道还连着吗？')
T.store.add(SESSION, '冷启动要等 SSD 缓存热起来，第一次用会慢一点。', '')

const props = {
  sessionId: SESSION,
  inputActions: { setDraft() {}, submit() {} },
  useInput: (sel) => sel({ draft: '', phase: 'plain' }),
}
const click = (el) => el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))

// 折叠态
const root = createRoot(document.getElementById('root'))
await act(async () => {
  root.render(h(Dock, props))
})
const collapsedMarkup = document.getElementById('root').innerHTML

// 展开态（点一下折叠条）
const root2 = createRoot(document.getElementById('root2'))
await act(async () => {
  root2.render(h(Dock, props))
})
await act(async () => {
  click(document.querySelector('#root2 .qa-toggle'))
})
const expandedMarkup = document.getElementById('root2').innerHTML

// 选区浮层（原生 DOM）：先让 live.sessionId 有值，再骗一次选区
const rect = { left: 120, top: 700, right: 520, bottom: 722, width: 400, height: 22 }
dom.window.getSelection = () => {
  const range = {
    commonAncestorContainer: document.getElementById('p1').firstChild,
    startContainer: document.getElementById('p1').firstChild,
    getBoundingClientRect: () => rect,
    getClientRects: () => [rect],
    intersectsNode: () => false,
    cloneRange: () => range,
  }
  return {
    isCollapsed: false,
    rangeCount: 1,
    toString: () => '冷启动要等 SSD 缓存热起来',
    removeAllRanges() {},
    getRangeAt: () => range,
  }
}
await act(async () => {
  document.dispatchEvent(new dom.window.MouseEvent('pointerup', { bubbles: true }))
  await new Promise((r) => setTimeout(r, 60))
})
// 新流程是两段式：选中只出小图标，点了图标才出输入框
const triggerEl = document.getElementById('dsh-quote-ask-popup-trigger')
if (!triggerEl) throw new Error('小图标没渲染出来')
// 小图标的样子也要能看见（悬停效果就是在这个元素上改的）：留一份静态副本，去掉贴选区的行内定位
const triggerMarkup = triggerEl.outerHTML.replace(/\sstyle="[^"]*"/, '')
await act(async () => {
  triggerEl.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
  await new Promise((r) => setTimeout(r, 30))
})
const popup = document.getElementById('dsh-quote-ask-popup')
if (!popup) throw new Error('点了小图标后输入框没渲染出来')
popup.querySelector('.qa-popup-input').value = '容器重启后飞书通道还连着吗？'
// 预览里让它就地摆着：清掉跟选区定位的行内 left/top（真身是 fixed 贴选区，这里要内联展示）
popup.style.cssText = ''
// input 的 value 不会出现在 outerHTML 里，补进属性方便预览
const popupMarkup = popup.outerHTML.replace(/(<input\b[^>]*?)(\/?>)/, '$1 value="容器重启后飞书通道还连着吗？"$2')

const pluginCss = document.getElementById('dsh-quote-ask-style').textContent
const popupCss = document.getElementById('dsh-quote-ask-popup-style').textContent

// ---- 主题变量 ---------------------------------------------------------------------

const TOKENS = {
  // 全部取自本机安装树的 dsh 静态色阶（--dsw-static-neutral-bluish-* / --dsw-static-deepseek-*），
  // 也就是 dsh 自己那两套主题解析出来的真实值 —— 不是估的：
  light: `--dsw-alias-brand-primary:#0f1115;--dsw-alias-button-primary-fill:#0f1115;
  --dsw-alias-label-primary-foreground:#fff;--dsw-alias-label-primary:#0f1115;
  --dsw-alias-label-secondary:#61666b;--dsw-alias-label-tertiary:#81858c;
  --dsw-alias-bg-base:#ffffff;--dsw-alias-bg-layer-1:#ffffff;--dsw-alias-bg-layer-2:#ffffff;--dsw-alias-bg-layer-3:#ffffff;
  --dsw-alias-border-l1:#0000000a;--dsw-alias-border-l2:#0000001a;--dsw-alias-border-l3:#0000001f;
  --dsw-alias-interactive-bg-hover:rgba(0,0,0,.06);--dsw-alias-interactive-bg-hover-solid:#f1f3f5;
  --dsw-alias-link:#4176e6;
  --dsw-specific-menu:#ffffff;--dsw-specific-input-major:#ffffff;--dsw-specific-bubble:#edf3fe;
  --dsw-elevation-panel:0 3px 8px rgba(0,0,0,.03),0 0 16px rgba(0,0,0,.02);
  --dsw-elevation-soft:0 4px 16px rgba(0,0,0,.03),0 0 24px rgba(0,0,0,.03);`,
  dark: `--dsw-alias-brand-primary:#f9fafb;--dsw-alias-button-primary-fill:#f9fafb;
  --dsw-alias-label-primary-foreground:#0f1115;--dsw-alias-label-primary:#f9fafb;
  --dsw-alias-label-secondary:#cfd3d6;--dsw-alias-label-tertiary:#adb2b8;
  --dsw-alias-bg-base:#151517;--dsw-alias-bg-layer-1:#232324;--dsw-alias-bg-layer-2:#2c2c2e;--dsw-alias-bg-layer-3:#353638;
  --dsw-alias-border-l1:#ffffff0f;--dsw-alias-border-l2:#ffffff1f;--dsw-alias-border-l3:#ffffff29;
  --dsw-alias-interactive-bg-hover:rgba(255,255,255,.08);--dsw-alias-interactive-bg-hover-solid:#353638;
  --dsw-alias-link:#679efe;
  --dsw-specific-menu:#353638;--dsw-specific-input-major:#2c2c2e;--dsw-specific-bubble:#2c2c2e;
  --dsw-elevation-panel:0 3px 8px rgba(0,0,0,.4),0 0 16px rgba(0,0,0,.25);
  --dsw-elevation-soft:0 4px 16px rgba(0,0,0,.35),0 0 24px rgba(0,0,0,.25);`,
}

const shellCss = `
  *{box-sizing:border-box}
  body{margin:0;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);
    font:14px/20px var(--dsw-font-sans,system-ui,-apple-system,'Segoe UI',sans-serif)}
  .stage{max-width:900px;margin:0 auto;padding:28px 24px 80px;
    --dsh-composer-side-clearance:16px;--dsh-composer-card-max-width:760px}
  .tag{display:inline-block;margin-bottom:14px;padding:3px 9px;border-radius:999px;
    border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-tertiary);font-size:12px;font-weight:600}
  .h{display:block;margin:44px 0 10px;color:var(--dsw-alias-label-tertiary);font-size:12px}
  .ai{margin:0;max-width:min(560px,100%);padding:10px 16px;border-radius:18px;
    background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1)}
  /* 照抄 dsh 的真实几何：dock 的父容器 = card-max + 2*side-clearance 且自身不带内边距，
     卡片才在带 side-clearance 内边距的里层 —— 插件据此算出的宽度才和输入框一样宽 */
  .composer-stack{position:relative;max-width:calc(var(--dsh-composer-card-max-width) + 2 * var(--dsh-composer-side-clearance));margin:0 auto}
  .composer-stack.expanded{padding-top:220px}
  .card-wrap{padding:0 var(--dsh-composer-side-clearance)}
  .card{display:flex;gap:10px;align-items:flex-end;padding:10px 12px;border-radius:22px;width:100%;
    background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2);
    box-shadow:var(--dsw-elevation-panel)}
  .card input{flex:1;border:0;background:transparent;color:inherit;font:inherit;outline:none}
  .card button{border:0;border-radius:16px;padding:7px 14px;font:600 14px/20px inherit;cursor:pointer;
    background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}
  /* 预览里让浮层就地摆着，而不是 fixed 到视口 */
  .popup-slot #dsh-quote-ask-popup{position:relative;left:auto;top:auto}
  .popup-slot{margin:10px 0 0 8px;height:44px}
  /* 小图标在真身里 fixed 贴着选区，这里同样内联摆着；悬停效果把鼠标划上去就能看到 */
  .trigger-slot #dsh-quote-ask-popup-trigger{position:relative;left:auto;top:auto}
  .trigger-slot{margin:12px 0 0 8px;height:30px}
  .note{margin:8px 0 0;color:var(--dsw-alias-label-tertiary);font-size:12px}
`

function page(theme, themeLabel) {
  const dark = theme === 'dark'
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>dsh-quote-ask 预览 ${themeLabel}</title>
<style>
:root{${TOKENS[theme]} --dsw-font-sans:system-ui,-apple-system,'Segoe UI','Microsoft YaHei',sans-serif}
${shellCss}
${pluginCss}
${popupCss}
</style>
</head>
<body${dark ? ' data-ds-dark-theme' : ''}>
<div class="stage">
  <span class="tag">${themeLabel} · 真组件 + dsh 真实 token</span>

  <span class="h">① 选中 AI 回复里的文字 → 选区旁只出一个小图标（不抢焦点、不碰选区；鼠标划上去看悬停态）</span>
  <div class="ai">Agent 跑完一轮后，把结论写在这里：服务已经重启，三个容器都起来了。</div>
  <div class="trigger-slot">${triggerMarkup}</div>

  <span class="h">② 点一下小图标才出输入框（输入框 + 按钮），回车加入待发送</span>
  <div class="popup-slot">${popupMarkup}</div>

  <span class="h">③ 待发送条（输入框上方 · 折叠态）：最新那条追问 + 数量，点一下展开</span>
  <div class="composer-stack" id="stack-collapsed">
    ${collapsedMarkup}
    <div class="card-wrap"><div class="card"><input placeholder="输入消息…" disabled><button>发送</button></div></div>
  </div>

  <span class="h">④ 点开之后（展开态）：全部条目、逐条删、全部清空</span>
  <div class="composer-stack expanded" id="stack-expanded">
    ${expandedMarkup}
    <div class="card-wrap"><div class="card"><input placeholder="输入消息…" disabled><button>发送</button></div></div>
  </div>

  <p class="note">发送时拼成 Markdown（> 引用N：+ 代码块原文 + 追问：）随消息一起发出；
  只有「引用N：」那行带 &gt;，由 dsh 渲染成引用标签；原文照旧是完整的代码块 —— 本插件不再覆盖消息气泡。</p>
</div>
<script>
// 用真实排版算一遍选区高亮的位置（插件在真机上就是这么画的，这里只是把结果静态化方便看）
(function () {
  var node = document.querySelector('.ai').firstChild;
  var r = document.createRange();
  r.setStart(node, 0);
  r.setEnd(node, Math.min(30, node.textContent.length));
  var hl = document.createElement('div');
  hl.id = 'dsh-quote-ask-popup-hl';
  hl.innerHTML = Array.prototype.map
    .call(r.getClientRects(), function (b) {
      return '<span style="left:' + b.left + 'px;top:' + b.top + 'px;width:' + b.width + 'px;height:' + b.height + 'px"></span>';
    })
    .join('');
  document.body.appendChild(hl);
})();
</script>
</body></html>`
}

const out = import.meta.dirname
fs.writeFileSync(path.join(out, 'preview-light.html'), page('light', '浅色'), 'utf8')
fs.writeFileSync(path.join(out, 'preview-dark.html'), page('dark', '深色'), 'utf8')
console.log('✅ 已生成', path.join(out, 'preview-light.html'), '和', path.join(out, 'preview-dark.html'))
