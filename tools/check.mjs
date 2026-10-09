// 一键检查本仓的 dsh 插件：语法 → 冒烟测试 → 预览页生成。
//
//   node tools/check.mjs            # 全部（本仓就一个）
//   node tools/check.mjs quote-ask  # 可选写法
//   node tools/check.mjs --deps-only
//
// 测试依赖走 tools/deps.mjs 的共享目录；单独跑测试时仍可用 env 指向自己的目录。
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ensureDeps, depsDir } from './deps.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// depsEnv：插件的 test/*.mjs 认哪些环境变量（都指向同一份共享依赖）
const PLUGINS = {
  'quote-ask': {
    dir: '.',
    depsEnv: ['QUOTEASK_TEST_DEPS'],
    tests: ['client-smoke.mjs'],
  },
}

const argv = process.argv.slice(2)
const depsOnly = argv.includes('--deps-only')
const picked = argv.filter((a) => !a.startsWith('-'))
const names = picked.length ? picked : Object.keys(PLUGINS)
for (const n of names) {
  if (!PLUGINS[n]) {
    console.error(`未知插件：${n}（可选：${Object.keys(PLUGINS).join(' / ')}）`)
    process.exit(2)
  }
}

const shared = ensureDeps()
console.log(`[deps] ${depsDir()}`)
if (depsOnly) process.exit(0)

let failed = 0
const results = []

function run(label, cmd, args, cwd, env) {
  const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8' })
  const ok = r.status === 0
  const out = `${r.stdout || ''}${r.stderr || ''}`.trimEnd()
  results.push({ label, ok })
  if (!ok) {
    failed++
    console.log(`\n✗ ${label}`)
    console.log(out.split('\n').slice(-25).join('\n'))
  } else {
    // 成功时只回显最后一行（测试脚本自己那行 ✅ / 统计）
    const last = out.split('\n').filter((l) => l.trim()).pop() || ''
    console.log(`✓ ${label}${last ? `  — ${last.trim().slice(0, 120)}` : ''}`)
  }
  return r
}

for (const name of names) {
  const cfg = PLUGINS[name]
  const cwd = path.join(ROOT, cfg.dir)
  if (!fs.existsSync(cwd)) {
    console.error(`✗ ${name}：目录不存在 ${cwd}`)
    failed++
    continue
  }
  const env = { ...process.env }
  for (const k of cfg.depsEnv) env[k] = shared

  console.log(`\n──── ${name} (${cfg.dir}) ────`)
  for (const f of ['src/index.js', 'src/client.js']) {
    if (fs.existsSync(path.join(cwd, f))) run(`${name}: 语法 ${f}`, process.execPath, ['--check', f], cwd, env)
  }
  for (const t of cfg.tests) {
    if (fs.existsSync(path.join(cwd, 'test', t))) run(`${name}: ${t}`, process.execPath, [path.join('test', t)], cwd, env)
  }
  if (fs.existsSync(path.join(cwd, 'test', 'preview.mjs'))) {
    run(`${name}: 生成预览页`, process.execPath, [path.join('test', 'preview.mjs')], cwd, env)
  }
}

const okCount = results.filter((r) => r.ok).length
console.log(`\n════ ${okCount}/${results.length} 步通过${failed ? `，${failed} 步失败` : '，全绿'} ════`)
process.exit(failed ? 1 : 0)
