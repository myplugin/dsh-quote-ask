#!/usr/bin/env node
// 把本插件装进 DSH 的 web profile 和/或桌面客户端的 desktop profile，并做静态校验。
//
//   node tools/install.mjs                        # 装到 web + desktop（默认 both）
//   node tools/install.mjs --profile desktop      # 只装桌面客户端
//   node tools/install.mjs --profile web --dry-run
//   node tools/install.mjs --profile both --verify
//
// 零依赖、Node ESM、Windows/macOS 通用。本文件在两个插件里内容相同，
// 插件名 / 元数据都从本脚本所在目录的 package.json 读取。
//
// 背景（实测，dsh 0.2.1-rc.2 桌面客户端 + 0.2.0-rc.2 npm 版）：
// - `dsh web` 用 $DSH_HOME/profiles/web；桌面客户端用保留的 $DSH_HOME/profiles/desktop。
// - desktop profile 只能由桌面客户端自带的 CLI 管理；npm 全局的 dsh 会拒绝：
//   `profile "desktop" is managed exclusively by the Electron application`。
// - 两个 profile 的插件加载机制相同：package.json 的 dsh.client.platform 仍是 'web'，
//   桌面客户端照常组装 client bundle，所以本插件不需要为桌面端改代码。
// - 装完不重建、不重新打包；web 重启 host、桌面客户端重启应用后才加载。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_HOME = path.join(os.homedir(), '.dsh')
const WIN = process.platform === 'win32'
const ADD_TIMEOUT_MS = 15 * 60 * 1000

function readPluginNameEarly() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
    return pkg.name || '本插件'
  } catch {
    return '本插件'
  }
}
const PLUGIN_NAME = readPluginNameEarly()

const USAGE = `\
dsh 插件安装脚本：把 ${PLUGIN_NAME} 装进 Web / 桌面客户端的 profile。

用法：
  node tools/install.mjs [选项]

选项：
  --profile <web|desktop|both>  要安装的 profile（默认 both）
  --dsh <路径>                  指定 dsh CLI；不指定时自动探测：web 用 PATH 上的 dsh，
                                桌面用客户端自带的 CLI。两个 profile 同时装时同一 CLI 会复用
  --dry-run                     只打印安装计划，不执行命令、不写任何文件
  --verify                      只做静态校验（不安装、不需要 CLI）
  -h, --help                    显示本帮助

示例：
  node tools/install.mjs --profile desktop
  node tools/install.mjs --profile both --dry-run
  node tools/install.mjs --profile web --verify

环境变量：
  DSH_HOME              覆盖 harness home（默认 ~/.dsh）
  DSH_DESKTOP_CLI       覆盖桌面客户端自带 CLI 的路径
`

const argv = process.argv.slice(2)
const opts = { profile: 'both', dsh: '', dryRun: false, verify: false }

function usageError(message) {
  console.error(`✗ ${message}`)
  console.error(`\n${USAGE}`)
  process.exit(2)
}

for (let i = 0; i < argv.length; i++) {
  const arg = argv[i]
  if (arg === '-h' || arg === '--help') {
    console.log(USAGE)
    process.exit(0)
  } else if (arg === '--dry-run') {
    opts.dryRun = true
  } else if (arg === '--verify' || arg === '--check') {
    opts.verify = true
  } else if (arg === '--profile') {
    const value = argv[++i]
    if (!value) usageError('--profile 缺少取值（web / desktop / both）')
    opts.profile = value
  } else if (arg.startsWith('--profile=')) {
    opts.profile = arg.slice('--profile='.length)
  } else if (arg === '--dsh') {
    const value = argv[++i]
    if (!value) usageError('--dsh 缺少 CLI 路径')
    opts.dsh = value
  } else if (arg.startsWith('--dsh=')) {
    opts.dsh = arg.slice('--dsh='.length)
  } else {
    usageError(`未知参数：${arg}`)
  }
}

if (opts.profile !== 'web' && opts.profile !== 'desktop' && opts.profile !== 'both') {
  usageError(`--profile 只能是 web / desktop / both，收到：${opts.profile}`)
}
if (opts.dryRun && opts.verify) usageError('--dry-run 与 --verify 不能同时使用')

const PROFILES = opts.profile === 'both' ? ['web', 'desktop'] : [opts.profile]

// ────────────────────────────── 小工具 ──────────────────────────────

let failures = 0
let dshHome = DEFAULT_HOME

function section(title) {
  console.log(`\n──── ${title} ────`)
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function expandTilde(p) {
  if (p === '~') return os.homedir()
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2))
  return p
}

function resolveDshHome() {
  const raw = (process.env.DSH_HOME || '').trim()
  if (!raw) return DEFAULT_HOME
  return path.resolve(expandTilde(raw))
}

function samePath(a, b) {
  const canon = (p) => {
    let r = path.resolve(p)
    try {
      r = fs.realpathSync.native(p)
    } catch {
      // 路径还不存在时按字面比较
    }
    r = path.resolve(r)
    return WIN ? r.toLowerCase() : r
  }
  return canon(a) === canon(b)
}

// 返回 p 相对 base 的路径（p 在 base 内），否则 null
function relativeInside(base, p) {
  const r = path.relative(path.resolve(base), path.resolve(p))
  if (r === '') return ''
  if (r.startsWith('..') || path.isAbsolute(r)) return null
  return r
}

function homeLabel() {
  return samePath(dshHome, DEFAULT_HOME) ? '~/.dsh' : '$DSH_HOME'
}

function displayPath(p) {
  const abs = path.resolve(p)
  const inHome = relativeInside(dshHome, abs)
  if (inHome !== null) return inHome === '' ? homeLabel() : `${homeLabel()}/${inHome.split(path.sep).join('/')}`
  const inRoot = relativeInside(ROOT, abs)
  if (inRoot !== null) return inRoot === '' ? '.' : `./${inRoot.split(path.sep).join('/')}`
  return abs
}

function truncate(s, n) {
  return s.length <= n ? s : `${s.slice(0, n - 1)}…`
}

function lastMeaningfulLine(text) {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  return lines.length ? lines[lines.length - 1] : ''
}

function formatElapsed(ms) {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`
}

function findOnPath(names) {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean)
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name)
      if (!isFile(candidate)) continue
      if (!WIN) {
        try {
          fs.accessSync(candidate, fs.constants.X_OK)
        } catch {
          continue
        }
      }
      return candidate
    }
  }
  return ''
}

function quoteWin(arg) {
  if (arg === '') return '""'
  return /^[A-Za-z0-9_\-.:/\\@+]+$/.test(arg) ? arg : `"${arg.replace(/"/g, '""')}"`
}

function displayCommand(cli, args) {
  const all = [cli.command, ...cli.prefixArgs, ...args]
  const parts = all.map((a) => (/\s/.test(a) ? `"${a}"` : a))
  return parts.join(' ')
}

// Windows 上 .cmd/.bat/.ps1 必须经 shell 启动；.exe 直接 spawn，避免 cmd 转义问题。
function runCli(cli, args) {
  const full = [...cli.prefixArgs, ...args]
  const base = path.basename(cli.command).toLowerCase()
  const started = Date.now()
  let r
  if (WIN && !/\.(exe|com)$/.test(base)) {
    r = spawnSync([cli.command, ...full].map(quoteWin).join(' '), {
      shell: true,
      windowsHide: true,
      encoding: 'utf8',
      timeout: ADD_TIMEOUT_MS,
      maxBuffer: 32 * 1024 * 1024,
    })
  } else {
    r = spawnSync(cli.command, full, {
      windowsHide: WIN,
      encoding: 'utf8',
      timeout: ADD_TIMEOUT_MS,
      maxBuffer: 32 * 1024 * 1024,
    })
  }
  r.elapsed = Date.now() - started
  return r
}

function cliOutput(r) {
  return `${r.stdout || ''}\n${r.stderr || ''}`.trim()
}

// ────────────────────────────── CLI 解析 ──────────────────────────────

function resolveDshOverride() {
  const raw = (opts.dsh || '').trim()
  if (!raw) return null
  const expanded = expandTilde(raw)
  let resolved = ''
  if (path.isAbsolute(expanded) || expanded.includes('/') || expanded.includes('\\')) {
    resolved = path.resolve(expanded)
  } else {
    resolved = findOnPath(WIN ? [expanded, `${expanded}.cmd`, `${expanded}.exe`] : [expanded])
  }
  if (!resolved || !isFile(resolved)) {
    usageError(`--dsh 指定的 CLI 不存在：${raw}`)
  }
  return { label: `${resolved}（--dsh 指定）`, command: resolved, prefixArgs: [], kind: 'override' }
}

function resolveWebCli() {
  const found = findOnPath(WIN ? ['dsh.cmd', 'dsh.exe', 'dsh.bat', 'dsh'] : ['dsh'])
  if (found) {
    return { label: `${found}（PATH 上的 dsh）`, command: found, prefixArgs: [], kind: 'path' }
  }
  const npx = findOnPath(WIN ? ['npx.cmd', 'npx.exe', 'npx'] : ['npx'])
  if (npx) {
    return {
      label: `${npx} -y @deepseek-ai/dsh（PATH 上没有 dsh，回退 npx，需要网络）`,
      command: npx,
      prefixArgs: ['-y', '@deepseek-ai/dsh'],
      kind: 'npx',
    }
  }
  return null
}

function desktopCliCandidates() {
  const list = []
  const override = (process.env.DSH_DESKTOP_CLI || '').trim()
  if (override) list.push({ p: path.resolve(expandTilde(override)), source: 'DSH_DESKTOP_CLI' })
  if (WIN) {
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files'
    const bin = ['resources', 'runtime', 'cli', 'bin']
    list.push({ p: path.join(local, 'Programs', 'DeepSeek Harness', ...bin, 'dsh.cmd'), source: '默认安装目录' })
    list.push({ p: path.join(local, 'DeepSeek Harness', ...bin, 'dsh.cmd'), source: '旧版安装目录' })
    list.push({ p: path.join(programFiles, 'DeepSeek Harness', ...bin, 'dsh.cmd'), source: 'Program Files' })
  } else if (process.platform === 'darwin') {
    list.push({
      p: '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh',
      source: '默认安装位置',
    })
    list.push({
      p: path.join(os.homedir(), 'Applications', 'DeepSeek Harness.app', 'Contents', 'Resources', 'runtime', 'cli', 'bin', 'dsh'),
      source: '用户 Applications',
    })
  } else {
    list.push({
      p: path.join(os.homedir(), 'Applications', 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin', 'dsh'),
      source: 'Linux 解包目录',
    })
  }
  return list
}

function resolveDesktopCli() {
  const candidates = desktopCliCandidates()
  for (const c of candidates) {
    if (isFile(c.p)) {
      return { label: `${c.p}（桌面客户端自带 CLI，来自${c.source}）`, command: c.p, prefixArgs: [], kind: 'desktop' }
    }
  }
  return { missing: true, candidates }
}

function resolveCliFor(profileName, override) {
  if (override) return override
  if (profileName === 'desktop') return resolveDesktopCli()
  return resolveWebCli()
}

function describeMissingCli(profileName, cli) {
  if (profileName !== 'desktop') {
    failures++
    console.error('✗ 找不到管理 web profile 的 dsh CLI：PATH 上没有 dsh，也没有 npx。')
    console.error('  处理建议：')
    console.error('    1) 用 --dsh <路径> 指定 dsh CLI；')
    console.error('    2) 或先 `npm i -g @deepseek-ai/dsh` 再重试。')
    return
  }
  failures++
  console.error('✗ 找不到桌面客户端自带的 dsh CLI（npm 全局的 dsh 不能管理 desktop profile）。')
  console.error('  已探测：')
  for (const c of cli.candidates) console.error(`    - ${c.p}（${c.source}）`)
  console.error('  处理建议：')
  console.error('    1) 用 --dsh <路径> 或环境变量 DSH_DESKTOP_CLI 指定桌面 CLI；')
  console.error('    2) 或改用应用内安装：桌面客户端侧边栏「插件」→「添加插件」→ 填本目录绝对路径；')
  console.error('    3) 只装 web 的话用 --profile web。')
}

// ────────────────────────────── 插件 / profile 元数据 ──────────────────────────────

function resolvePlugin() {
  const pkgPath = path.join(ROOT, 'package.json')
  let pkg
  try {
    pkg = readJson(pkgPath)
  } catch (err) {
    console.error(`✗ 读不到插件元数据：${pkgPath}\n  ${err.message}`)
    process.exit(1)
  }
  if (!pkg.name) {
    console.error(`✗ 插件 package.json 缺少 name：${pkgPath}`)
    process.exit(1)
  }
  return { pkg, name: pkg.name }
}

function exportTargets(value) {
  if (typeof value === 'string') return [value]
  if (value && typeof value === 'object') {
    const out = []
    for (const v of Object.values(value)) out.push(...exportTargets(v))
    return out
  }
  return []
}

function patchFilesOf(pkg) {
  const patch = pkg?.dsh?.bundle?.patch
  if (typeof patch === 'string') return [patch]
  if (Array.isArray(patch)) return patch.filter((p) => typeof p === 'string')
  return []
}

// 插件源码自身的静态检查：平台声明、client 入口、bundle patch 文件是否齐全。
function checkPluginMetadata(dir) {
  const checks = []
  const add = (ok, name, detail) => checks.push({ ok, name, detail: detail || '' })
  let pkg
  try {
    pkg = readJson(path.join(dir, 'package.json'))
    add(true, '插件 package.json 可解析', displayPath(path.join(dir, 'package.json')))
  } catch (err) {
    add(false, '插件 package.json 可解析', err.message)
    return { checks, pkg: null }
  }

  const platform = pkg?.dsh?.client?.platform
  add(
    platform === 'web',
    "dsh.client.platform === 'web'（桌面客户端也用 web 加载机制）",
    platform === undefined ? '未声明' : `实际值：${JSON.stringify(platform)}`,
  )

  const targets = exportTargets(pkg?.exports?.['./client'])
  if (!targets.length) {
    add(false, 'exports["./client"] 已声明', '未声明')
  } else {
    const missing = targets.filter((t) => !isFile(path.resolve(dir, t)))
    add(missing.length === 0, 'exports["./client"] 指向的文件存在', missing.length ? `缺失：${missing.join(', ')}` : targets.join(', '))
  }

  const patches = patchFilesOf(pkg)
  if (!patches.length) {
    add(false, 'dsh.bundle.patch 已声明', '未声明')
  } else {
    const missing = patches.filter((p) => !isFile(path.resolve(dir, p)))
    add(missing.length === 0, 'dsh.bundle.patch 指向的文件存在', missing.length ? `缺失：${missing.join(', ')}` : patches.join(', '))
  }
  return { checks, pkg }
}

// 安装后的静态校验：profile 依赖 / bundles / node_modules 副本 / client 与 patch 入口。
function validateProfile(profileName, pluginName) {
  const profileDir = path.join(dshHome, 'profiles', profileName)
  const checks = []
  const add = (ok, name, detail) => checks.push({ ok, name, detail: detail || '' })

  const pkgPath = path.join(profileDir, 'package.json')
  let data
  if (!isFile(pkgPath)) {
    add(false, 'profile package.json 存在', `${displayPath(pkgPath)} 不存在`)
    return checks
  }
  try {
    data = readJson(pkgPath)
    add(true, 'profile package.json 可解析', displayPath(pkgPath))
  } catch (err) {
    add(false, 'profile package.json 可解析', err.message)
    return checks
  }

  const dep = data?.dependencies?.[pluginName]
  if (typeof dep !== 'string' || !dep.startsWith('link:')) {
    add(
      false,
      `dependencies["${pluginName}"] 是指向本目录的 link:`,
      dep === undefined ? '未登记该依赖' : `实际值：${JSON.stringify(dep)}`,
    )
  } else {
    const raw = dep.slice('link:'.length)
    const depTarget = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(profileDir, raw)
    add(
      samePath(depTarget, ROOT),
      `dependencies["${pluginName}"] 指向本目录`,
      samePath(depTarget, ROOT) ? dep : `实际指向 ${depTarget}，期望 ${ROOT}`,
    )
  }

  const bundles = data?.dsh?.profile?.bundles
  const hasBundle = Array.isArray(bundles) && bundles.includes(pluginName)
  add(
    hasBundle,
    `dsh.profile.bundles 含 ${pluginName}`,
    hasBundle ? `共 ${bundles.length} 个 bundle` : 'bundles 里没有它，客户端不会加载本插件',
  )

  const installedDir = path.join(profileDir, 'node_modules', pluginName)
  const installedPkgPath = path.join(installedDir, 'package.json')
  if (!isFile(installedPkgPath)) {
    add(false, 'node_modules 下已安装', `${displayPath(installedPkgPath)} 读不到`)
    return checks
  }
  let installedPkg
  try {
    installedPkg = readJson(installedPkgPath)
    add(true, 'node_modules 下已安装', displayPath(installedPkgPath))
  } catch (err) {
    add(false, 'node_modules 下已安装', `package.json 不可解析：${err.message}`)
    return checks
  }
  add(installedPkg.name === pluginName, '安装副本包名一致', `实际：${installedPkg.name}`)

  const installedPlatform = installedPkg?.dsh?.client?.platform
  add(
    installedPlatform === 'web',
    "dsh.client.platform === 'web'",
    installedPlatform === undefined ? '未声明' : `实际值：${JSON.stringify(installedPlatform)}`,
  )

  const targets = exportTargets(installedPkg?.exports?.['./client'])
  if (!targets.length) {
    add(false, 'exports["./client"] 已声明', '未声明')
  } else {
    const missing = targets.filter((t) => !isFile(path.resolve(installedDir, t)))
    add(
      missing.length === 0,
      'exports["./client"] 指向的文件存在',
      missing.length ? `缺失：${missing.join(', ')}` : targets.join(', '),
    )
  }

  const patches = patchFilesOf(installedPkg)
  if (!patches.length) {
    add(false, 'dsh.bundle.patch 已声明', '未声明')
  } else {
    const missing = patches.filter((p) => !isFile(path.resolve(installedDir, p)))
    add(missing.length === 0, 'dsh.bundle.patch 指向的文件存在', missing.length ? `缺失：${missing.join(', ')}` : patches.join(', '))
  }
  return checks
}

function printChecks(checks, { indent = '  ' } = {}) {
  for (const c of checks) {
    const mark = c.ok ? '✓' : '✗'
    console.log(`${indent}${mark} ${c.name}${c.detail ? ` — ${c.detail}` : ''}`)
  }
  return checks.every((c) => c.ok)
}

// 已安装状态（dry-run / 计划阶段用，只读）
function inspectProfile(profileName, pluginName) {
  const profileDir = path.join(dshHome, 'profiles', profileName)
  const pkgPath = path.join(profileDir, 'package.json')
  if (!isFile(pkgPath)) return { exists: false, installed: false, dep: undefined, depOk: false, detail: 'profile 尚未初始化' }
  try {
    const data = readJson(pkgPath)
    const dep = data?.dependencies?.[pluginName]
    const bundles = data?.dsh?.profile?.bundles
    const bundleOk = Array.isArray(bundles) && bundles.includes(pluginName)
    const copyOk = isFile(path.join(profileDir, 'node_modules', pluginName, 'package.json'))
    let depOk = false
    let depDetail = '未登记'
    if (typeof dep === 'string') {
      if (dep.startsWith('link:')) {
        const raw = dep.slice('link:'.length)
        const target = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(profileDir, raw)
        depOk = samePath(target, ROOT)
        depDetail = depOk ? '已指向本目录' : `指向 ${target}`
      } else {
        depDetail = `不是 link:（${dep}）`
      }
    }
    const installed = depOk && bundleOk && copyOk
    return {
      exists: true,
      installed,
      dep,
      depOk,
      detail: installed
        ? '已安装（dependencies + bundles + node_modules 均就位）'
        : `未安装完整：dependencies ${depDetail}；bundles ${bundleOk ? '已登记' : '未登记'}；node_modules ${copyOk ? '可读' : '不可读'}`,
    }
  } catch (err) {
    return { exists: true, installed: false, dep: undefined, depOk: false, detail: `package.json 不可解析：${err.message}` }
  }
}

function desktopProfileInitialized(profileDir) {
  return isFile(path.join(profileDir, 'package.json'))
}

function printDesktopInitHint(profileDir) {
  console.error(`✗ desktop profile 还没初始化：${displayPath(profileDir)} 下没有 package.json。`)
  console.error('  desktop profile 由桌面客户端管理：先启动一次桌面客户端再重试（客户端启动时会初始化该 profile）。')
  console.error('  如果之后 CLI 提示需要退出应用，请完全退出客户端后再运行本脚本；装完必须重启客户端才会加载。')
}

// ────────────────────────────── 安装 ──────────────────────────────

function diagnoseFailure(profileName, cli, text) {
  const t = text || ''
  const hints = []
  if (/managed exclusively by the Electron application/i.test(t)) {
    hints.push('npm 全局的 dsh 不能管理桌面客户端的 desktop profile（CLI 直说了：profile "desktop" is managed exclusively by the Electron application）。')
    hints.push('改用桌面客户端自带的 CLI：--dsh "<客户端安装目录>/resources/runtime/cli/bin/dsh.cmd"（Windows 默认在 %LOCALAPPDATA%\\Programs\\DeepSeek Harness\\）；')
    hints.push('或者直接打开桌面客户端 → 侧边栏「插件」→「添加插件」→ 填本目录绝对路径；')
    hints.push('也可以去掉 --dsh 让脚本自动探测（--profile both 时 web 与 desktop 会分别用各自的 CLI）。')
  }
  if (/Open DeepSeek Harness Desktop once to initialize/i.test(t)) {
    hints.push('先启动一次桌面客户端再重试：它启动时会初始化 desktop profile；')
    hints.push('如果 CLI 仍要求退出应用，请完全退出客户端后再运行本脚本。')
  } else if (/fully quit it before running/i.test(t)) {
    hints.push('按提示先完全退出桌面客户端，再运行本脚本（装完重启客户端才加载）。')
  }
  if (/ENOENT|not recognized|不是内部或外部命令|command not found|No such file or directory/i.test(t)) {
    hints.push(`找不到可执行的 CLI：${cli.command}。检查路径或用 --dsh 指定。`)
  }
  if (/EACCES|permission denied|access is denied/i.test(t)) {
    hints.push(`没有权限执行 ${cli.command}：检查文件权限/杀软拦截。`)
  }
  if (/ERR_PNPM_FETCH|ETIMEDOUT|ECONNREFUSED|ENOTFOUND|network/i.test(t)) {
    hints.push('pnpm 拉包失败：检查网络与 npm/pnpm 源后重试（首次初始化 profile 需要下载基础包）。')
  }
  return [...new Set(hints)]
}

function runInstall(profileName, profileDir, cli, pluginName) {
  console.log(`  profile 目录：${displayPath(profileDir)}`)
  console.log(`  CLI：${cli.label}`)
  const args = ['plugin', '--profile', profileName, 'add', ROOT]
  console.log(`  执行：${displayCommand(cli, args)}`)
  console.log('  等待 pnpm 完成（首次初始化 profile 可能需要下载基础包，耗时较长）…')

  const r = runCli(cli, args)
  const text = cliOutput(r)
  if (r.status === 0) {
    console.log(`  ✓ 安装命令成功（${formatElapsed(r.elapsed)}）`)
    const tail = lastMeaningfulLine(text)
    if (tail) console.log(`    ${truncate(tail, 160)}`)
    return true
  }

  failures++
  let how
  if (r.error?.code === 'ETIMEDOUT') how = `CLI 超时（${formatElapsed(r.elapsed)}）`
  else if (r.error) how = `无法启动 CLI：${r.error.message}`
  else if (r.signal) how = `被信号 ${r.signal} 终止`
  else how = `退出码 ${r.status}`
  console.error(`✗ 安装命令失败（${how}）`)
  const lines = text.split(/\r?\n/).filter((l) => l.trim())
  if (lines.length) {
    console.error('  输出（末尾 20 行）：')
    for (const l of lines.slice(-20)) console.error(`    ${l}`)
  }
  const hints = diagnoseFailure(profileName, cli, text)
  if (hints.length) {
    console.error('\n  处理建议：')
    for (const h of hints) console.error(`    - ${h}`)
  }
  return false
}

function reportValidation(profileName, profileDir, pluginName) {
  section(`${profileName} profile 校验`)
  if (!desktopProfileInitialized(profileDir) && profileName === 'desktop') {
    printDesktopInitHint(profileDir)
    failures++
    return
  }
  const checks = validateProfile(profileName, pluginName)
  const ok = printChecks(checks)
  if (!ok) {
    failures++
    console.error(`  ✗ ${profileName} profile 校验未通过，客户端不会正确加载本插件。`)
    if (!desktopProfileInitialized(profileDir) && profileName === 'web') {
      console.error('  web profile 尚未初始化：先运行一次安装（CLI 会自动初始化 profile）。')
    }
  }
}

// ────────────────────────────── 主流程 ──────────────────────────────

const plugin = resolvePlugin()
dshHome = resolveDshHome()

console.log(`dsh 插件：${plugin.name}`)
console.log(`插件目录：${ROOT}`)
console.log(
  `DSH_HOME：${dshHome}${samePath(dshHome, DEFAULT_HOME) ? '' : '（环境变量/配置覆盖，非默认 ~/.dsh）'}`,
)
console.log(
  `profile：${PROFILES.join(' + ')}${opts.dryRun ? '   [dry-run：不执行、不写文件]' : ''}${opts.verify ? '   [verify：只做静态校验]' : ''}`,
)

// 插件源码自检（与安装无关，先做，失败就不必往下跑）
section('插件自检')
const meta = checkPluginMetadata(ROOT)
const metaOk = printChecks(meta.checks)
if (!metaOk) {
  console.error('\n✗ 插件自身元数据不完整，先把上面的问题修好再安装。')
  process.exit(1)
}

if (dshHome !== DEFAULT_HOME && PROFILES.includes('desktop')) {
  console.log(
    `\n提示：桌面客户端通常使用默认的 ~/.dsh；当前按 DSH_HOME 解析到 ${dshHome}。` +
      '除非客户端也用同样的 DSH_HOME 启动，否则请去掉 DSH_HOME 后再装 desktop profile。',
  )
}

const override = opts.dryRun || opts.verify ? null : resolveDshOverride()

if (opts.verify) {
  for (const profileName of PROFILES) {
    const profileDir = path.join(dshHome, 'profiles', profileName)
    section(`${profileName} profile 校验`)
    const checks = validateProfile(profileName, plugin.name)
    const ok = printChecks(checks)
    if (!ok) {
      failures++
      if (profileName === 'desktop' && !desktopProfileInitialized(profileDir)) printDesktopInitHint(profileDir)
    }
  }
} else if (opts.dryRun) {
  for (const profileName of PROFILES) {
    const profileDir = path.join(dshHome, 'profiles', profileName)
    section(`${profileName} profile（dry-run）`)
    const cli = resolveCliFor(profileName, null)
    if (cli?.missing) {
      describeMissingCli(profileName, cli)
      continue
    }
    if (!cli) {
      describeMissingCli(profileName, null)
      continue
    }
    const state = inspectProfile(profileName, plugin.name)
    console.log(`  profile 目录：${displayPath(profileDir)}（${state.exists ? '已初始化' : '尚未初始化'}）`)
    console.log(`  CLI：${cli.label}`)
    if (profileName === 'desktop' && !desktopProfileInitialized(profileDir)) {
      printDesktopInitHint(profileDir)
      failures++
      continue
    }
    console.log(`  将执行：${displayCommand(cli, ['plugin', '--profile', profileName, 'add', ROOT])}`)
    console.log(`  当前状态：${state.detail}`)
    if (state.exists && typeof state.dep === 'string' && !state.depOk) {
      console.log(`  安装会把 dependencies["${plugin.name}"] 的 link 更新为指向本目录（当前：${state.dep}）。`)
    }
    if (state.installed) console.log('  重复运行是幂等的：已装时只是重新 link 并补齐 bundles 登记。')
    console.log('  不会执行上面的命令，也不会写任何文件。')
  }
} else {
  for (const profileName of PROFILES) {
    const profileDir = path.join(dshHome, 'profiles', profileName)
    section(`${profileName} profile 安装`)
    const cli = resolveCliFor(profileName, override)
    if (!cli || cli.missing) {
      if (cli?.missing) describeMissingCli(profileName, cli)
      else describeMissingCli(profileName, null)
      continue
    }
    if (profileName === 'desktop' && !desktopProfileInitialized(profileDir)) {
      printDesktopInitHint(profileDir)
      failures++
      continue
    }
    if (override && PROFILES.length > 1) {
      console.log('  提示：--dsh 指定的同一个 CLI 会用于两个 profile；npm 版 dsh 管不了 desktop profile，若桌面这一步失败请去掉 --dsh。')
    }
    const installed = runInstall(profileName, profileDir, cli, plugin.name)
    if (installed) reportValidation(profileName, profileDir, plugin.name)
  }
}

// ────────────────────────────── 结尾指引 ──────────────────────────────

const count = PROFILES.length
if (opts.verify) {
  const ok = failures === 0
  console.log(`\n════ ${ok ? `校验通过：${count}/${count} 个 profile` : `校验未通过：${failures} 个 profile 有问题`} ════`)
  if (ok) {
    console.log('两个 profile 都正确登记了本插件。若刚装完还没重启，按下面步骤让它加载：')
    printRestartGuidance()
  }
  process.exit(ok ? 0 : 1)
}

if (opts.dryRun) {
  console.log(`\n════ dry-run 结束：${failures ? `有 ${failures} 项会让安装失败的前置问题` : '计划可执行'}；未执行命令、未写任何文件 ════`)
  process.exit(failures ? 1 : 0)
}

const ok = failures === 0
console.log(`\n════ ${ok ? '安装完成：所有 profile 校验通过' : `安装未完全成功：${failures} 个 profile 有问题`} ════`)
if (ok) printRestartGuidance()
process.exit(ok ? 0 : 1)

function printRestartGuidance() {
  section('下一步')
  for (const profileName of PROFILES) {
    if (profileName === 'web') {
      console.log('  Web（dsh web）：重启 web host 进程（host 半边只在启动时加载）→ 浏览器硬刷新（Windows/Linux Ctrl+Shift+R，macOS ⌘+Shift+R）。')
    } else {
      console.log('  桌面客户端：应用运行中也可以安装，但必须重启客户端才会加载 —— 菜单「重启应用与 Host」，或完全退出客户端后重新打开。')
    }
  }
  if (PROFILES.length > 1) {
    console.log('  两个 profile 互不影响：web 在 ~/.dsh/profiles/web，桌面客户端在 ~/.dsh/profiles/desktop；改哪边重启哪边即可。')
  }
  const webCli = resolveWebCli()
  const desktopCli = resolveDesktopCli()
  console.log('  卸载：')
  if (webCli) console.log(`    ${displayCommand(webCli, ['plugin', '--profile', 'web', 'remove', plugin.name])}`)
  if (desktopCli && !desktopCli.missing) {
    console.log(`    ${displayCommand(desktopCli, ['plugin', '--profile', 'desktop', 'remove', plugin.name])}`)
  } else {
    console.log('    desktop profile：桌面客户端侧边栏「插件」里移除，或用桌面自带 CLI 执行 plugin --profile desktop remove。')
  }
}
