// 测试依赖：react + react-dom + jsdom 装在临时目录，不进仓库（插件本身运行时零依赖）。
//
// 插件的 test/*.mjs 认环境变量 QUOTEASK_TEST_DEPS 指向依赖目录，
// tools/check.mjs 负责设好它；单独跑测试时也可以自己指。
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

export const DEP_SPECS = ['react@18.3.1', 'react-dom@18.3.1', 'jsdom@30.1.1']

export function depsDir() {
  if (process.env.DSH_PLUGIN_DEPS) return process.env.DSH_PLUGIN_DEPS
  const base = process.env.LOCALAPPDATA || os.tmpdir()
  return path.join(base, 'Temp', 'dsh-plugin-deps')
}

export function depsReady() {
  return fs.existsSync(path.join(depsDir(), 'node_modules', 'jsdom', 'package.json'))
}

export function ensureDeps() {
  const dir = depsDir()
  if (depsReady()) return dir
  fs.mkdirSync(dir, { recursive: true })
  const pkg = path.join(dir, 'package.json')
  if (!fs.existsSync(pkg)) {
    fs.writeFileSync(pkg, JSON.stringify({ name: 'dsh-plugin-deps', version: '1.0.0', private: true }, null, 2) + '\n')
  }
  console.log(`[deps] 准备共享测试依赖 → ${dir}`)
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const r = spawnSync(npm, ['install', '--no-audit', '--no-fund', ...DEP_SPECS], {
    cwd: dir,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
  if (r.status !== 0) throw new Error(`测试依赖安装失败（exit ${r.status}）：${dir}`)
  return dir
}
