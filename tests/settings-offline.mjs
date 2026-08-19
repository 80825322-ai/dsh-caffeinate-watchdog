// settings-offline.mjs — 离线真实验证：真实 Cordis runtime + 真实 SettingsProvider + 真实插件
//
// 验证 v0.3.0 存储切换（settings 命名空间）：
//   A. 插件在 settings 服务在场时注册命名空间成功、get() 返回 schema 默认值
//   B. HTTP setSettings → scope.update → 落盘临时 settings.yaml 的 caffeinate-watchdog: 棘
//   C. 外部改动（provider 层）→ scope.watch 触发 → 插件内存跟随
//   D. settings 服务缺席（ctx.get('settings')=undefined）→ 降级内存默认值不崩
//
// 运行：node tests/settings-offline.mjs
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const NS = 'caffeinate-watchdog'
const home = mkdtempSync(join(tmpdir(), 'caf-settings-'))
const yamlPath = join(home, 'settings.yaml')

// ── 真实 Cordis runtime（harness vendor；路径可用 DSH_HARNESS 环境变量覆盖） ──
const HARNESS = process.env.DSH_HARNESS || '/Users/wuchunhua/code/deepseek-harness'
const cordis = await import(HARNESS + '/vendor/cordis/lib/index.js')
const { Context } = cordis
const providerMod = await import(HARNESS + '/packages/settings/settings/lib/index.js')
const { SettingsProvider } = providerMod

// 最小 YAML 子集（本测试自产自销：顶层 key + 两空格缩进标量）
function parseMiniYaml(raw) {
  const out = {}
  let cur = null
  for (const line of raw.split('\n')) {
    if (/^\S.*:\s*$/.test(line)) { cur = line.slice(0, -1).trim(); out[cur] = {}; continue }
    if (cur && /^\s{2}(\S+):\s*(\S+)$/.test(line)) {
      const m = line.match(/^\s{2}(\S+):\s*(\S+)$/)
      out[cur][m[1]] = m[2] === 'true' ? true : m[2] === 'false' ? false : m[2]
    }
  }
  return out
}
function dumpMiniYaml(obj) {
  let out = ''
  for (const [k, v] of Object.entries(obj)) {
    out += k + ':\n'
    for (const [k2, v2] of Object.entries(v)) out += '  ' + k2 + ': ' + v2 + '\n'
  }
  return out
}

// ── 真实 SettingsProvider 子类：文件持久化（真 load/persist/publish 行为） ──
// 真实签名：load() → 整文档对象；persist(ns, section) → 按命名空间逐段写入
class FileProvider extends SettingsProvider {
  static inject = []
  static define = { name: 'settings' }
  writable = true
  constructor(ctx) { super(ctx, 'settings'); this.doc = {} }
  async load() {
    try { this.doc = parseMiniYaml(readFileSync(yamlPath, 'utf8')) } catch { this.doc = {} }
    return this.doc
  }
  async persist(ns, section) {
    this.doc[ns] = section
    writeFileSync(yamlPath, dumpMiniYaml(this.doc))
  }
  async prepareDocument() { return yamlPath }
  async publishExternal(ns, section) {
    // publish 接收完整 raw 文档：更新本段后整档提交
    this.doc[ns] = section
    writeFileSync(yamlPath, dumpMiniYaml(this.doc))
    this.publish({ ...this.doc })
  }
}

// ── 真实插件的伪宿主 ctx：挂到真实 Cordis App 上下文 ──
const plugin = (await import('../index.mjs')).default

function makePseudoCtx(realCtx, { withSettings }) {
  return {
    _disposers: [],
    effect(fn) { this._disposers.push(fn); realCtx.effect(fn) },
    on() { return () => {} },
    get(name) { return name === 'settings' && withSettings ? realCtx.settings : undefined },
    subprocess: { spawn() { return { pid: -1, done: Promise.resolve({ exitCode: 0 }), collected: null, terminate() {} } } },
    agents: { list: () => [] },
    timer: { interval() { return () => {} } },
    webServer: { _routes: [], register(route) { this._routes.push(route); return () => {} } },
  }
}

function drive(ctx, method, body) {
  const route = ctx.webServer._routes[0]
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
  const req = { url: '/caffeinate/api/' + method, on(ev, cb) { if (ev === 'data') chunks.forEach(c => cb(c)); if (ev === 'end') setImmediate(cb) } }
  return new Promise((resolve) => {
    const res = { writeHead() {}, end(s) { resolve(s ? JSON.parse(s) : null) } }
    route.handler(req, res)
  })
}

let failures = 0
function check(name, cond, detail) {
  if (cond) console.log('  ✅ ' + name)
  else { failures++; console.error('  ❌ ' + name + (detail ? ' — ' + detail : '')) }
}

// ── 场景 1：settings 在场（真实 provider + 真实 cordis ctx） ──
const app1 = new Context()
const provider = new FileProvider(app1)
app1.plugin({ apply: (ctx) => { /* provider 挂载由构造完成 */ } })
await provider.start?.()

const ctx1 = makePseudoCtx(app1, { withSettings: true })
plugin.apply(ctx1)

console.log('== A. 注册与默认值 ==')
const s0 = await drive(ctx1, 'getSettings')
check('默认值 enabled/idleSleep/displaySleep=true, clamshell=false',
  s0.enabled === true && s0.idleSleep === true && s0.displaySleep === true && s0.clamshell === false, JSON.stringify(s0))

console.log('== B. setSettings → settings.yaml 落盘 ==')
const s1 = await drive(ctx1, 'setSettings', { clamshell: true })
check('响应 clamshell=true', s1.clamshell === true, JSON.stringify(s1))
await new Promise(r => setTimeout(r, 100))
const yaml1 = readFileSync(yamlPath, 'utf8')
check('settings.yaml 出现 caffeinate-watchdog: 段', /^caffeinate-watchdog:\s*$/m.test(yaml1), yaml1)
check('段内 clamshell: true', /caffeinate-watchdog:[\s\S]*?\s{2}clamshell:\s*true/.test(yaml1), yaml1)
const st1 = await drive(ctx1, 'getStatus')
check('settingsSource=settings:caffeinate-watchdog', st1.settingsSource === 'settings:' + NS, JSON.stringify(st1))

console.log('== C. 外部改动 → watch 同步 ==')
await provider.publishExternal('caffeinate-watchdog', { enabled: false, idleSleep: true, displaySleep: true, clamshell: true })
await new Promise(r => setTimeout(r, 200))
const s2 = await drive(ctx1, 'getSettings')
check('外部 enabled=false 被插件感知', s2.enabled === false, JSON.stringify(s2))

// ── 场景 2：settings 缺席 ──
console.log('== D. settings 缺席 → 内存降级 ==')
const ctx2 = makePseudoCtx(app1, { withSettings: false })
plugin.apply(ctx2)
const s3 = await drive(ctx2, 'getSettings')
check('降级默认值不崩', s3.enabled === true && s3.clamshell === false, JSON.stringify(s3))
const s4 = await drive(ctx2, 'setSettings', { clamshell: true })
check('降级写入内存生效', s4.clamshell === true, JSON.stringify(s4))
const st2 = await drive(ctx2, 'getStatus')
check('settingsSource=memory', st2.settingsSource === 'memory', JSON.stringify(st2))

// 清理
for (const d of ctx1._disposers) try { d() } catch {}
for (const d of ctx2._disposers) try { d() } catch {}
await app1.dispose?.()
rmSync(home, { recursive: true, force: true })

console.log('')
if (failures > 0) { console.error(`❌ ${failures} 项失败`); process.exit(1) }
console.log('✅ 全部通过')
