// dsh-quote-ask Host 半：空实现。
//
// 这个插件是纯客户端功能（选字、追问、把结构化块随消息发出），所有逻辑都在
// src/client.js 里跑在浏览器侧；宿主半只需要存在，让 loader 有东西可挂载
// （package.json 的 exports["."] 必须能解析出一个真实的 ESM 模块）。
//
// ESM 模块格式（cordis bundle rule）：named exports apply / inject / name。
const name = 'quote-ask'
const inject = []

function apply() {
  console.log('[quote-ask] host ready (client-only plugin)')
}

export { apply, inject, name }
