// host-smoke.mjs — dsh-caffeinate-watchdog host 面集成冒烟测试
//
// 直接打当前运行的 DSH 服务的 /caffeinate/api HTTP 接口，验证合盖/sudo 逻辑。
// 前提：DSH web 已运行（dsh web），插件已加载。
//
// 覆盖（2026-08-18 用户要求重点验证合盖/sudo）：
//   1. checkSudoers：返回 configured + 无错误
//   2. getStatus：clamshellActive 反映真实 pmset 状态
//   3. setSettings clamshell 开/关：联动 pmset disablesleep 1/0
//   4. 总开关关闭 → 联动关闭合盖
//   5. 系统层验证：pmset -g 的 SleepDisabled 实际值
// 覆盖（2026-08-19 存储切至 settings 服务）：
//   6. settingsSource = settings:caffeinate-watchdog（宿主 settings 命名空间生效）
//   7. setSettings 后 ~/.dsh/settings.yaml 出现 caffeinate-watchdog: 段且值一致
//
// 运行：node tests/host-smoke.mjs

import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

const BASE = 'http://127.0.0.1:3080/caffeinate/api'
let failures = 0

function api(method, body) {
  const opts = { method: 'POST', headers: { 'Content-Type': 'application/json' } }
  if (body !== undefined) opts.body = JSON.stringify(body)
  return fetch(BASE + '/' + method, opts).then(r => r.json())
}

function pmsetSleepDisabled() {
  try {
    const out = execSync('pmset -g', { encoding: 'utf8' })
    const m = out.match(/SleepDisabled\s+(\d)/)
    return m ? m[1] : 'unknown'
  } catch (e) {
    return 'error:' + e.message
  }
}

function check(name, cond, detail) {
  if (cond) {
    console.log('  ✅ ' + name)
  } else {
    failures++
    console.error('  ❌ ' + name + (detail ? ' — ' + detail : ''))
  }
}

const settings0 = await api('getSettings')

console.log('== 1. checkSudoers ==')
const sudoers = await api('checkSudoers')
check('configured=true', sudoers.configured === true, JSON.stringify(sudoers))
check('无错误', !sudoers.error, sudoers.error)

console.log('== 2. getStatus（合盖当前状态）==')
const st0 = await api('getStatus')
check('clamshellActive 存在', typeof st0.clamshellActive === 'boolean', JSON.stringify(st0))
const sleep0 = pmsetSleepDisabled()
console.log('   pmset SleepDisabled = ' + sleep0)

console.log('== 3. 开启合盖 → pmset disablesleep 1 ==')
await api('setSettings', { enabled: true, clamshell: true })
await new Promise(r => setTimeout(r, 1500))
const sleepOn = pmsetSleepDisabled()
check('pmset SleepDisabled=1', sleepOn === '1', '实际=' + sleepOn)

console.log('== 4. 关闭合盖 → pmset disablesleep 0 ==')
await api('setSettings', { clamshell: false })
await new Promise(r => setTimeout(r, 1500))
const sleepOff = pmsetSleepDisabled()
check('pmset SleepDisabled=0', sleepOff === '0', '实际=' + sleepOff)

console.log('== 5. 总开关关闭 → 联动关闭合盖 ==')
await api('setSettings', { enabled: true, clamshell: true })
await new Promise(r => setTimeout(r, 1500))
await api('setSettings', { enabled: false })
await new Promise(r => setTimeout(r, 1500))
const sleepMaster = pmsetSleepDisabled()
check('总开关关闭后 SleepDisabled=0', sleepMaster === '0', '实际=' + sleepMaster)

console.log('== 6. 恢复默认（开总开关 + 合盖）==')
await api('setSettings', { enabled: true, clamshell: true })
await new Promise(r => setTimeout(r, 1500))
const sleepRestore = pmsetSleepDisabled()
check('恢复后 SleepDisabled=1', sleepRestore === '1', '实际=' + sleepRestore)

console.log('== 7. settings.yaml 落盘（settings 服务命名空间）==')
const stFinal = await api('getStatus')
check('settingsSource=settings:caffeinate-watchdog', stFinal.settingsSource === 'settings:caffeinate-watchdog', JSON.stringify(stFinal))
const settingsYamlPath = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'settings.yaml')
let sectionLine = null
let inSection = false
try {
  const lines = readFileSync(settingsYamlPath, 'utf8').split('\n')
  for (const line of lines) {
    if (/^caffeinate-watchdog:\s*$/.test(line)) { inSection = true; continue }
    if (inSection && /^\S/.test(line)) break // 下一个顶层键，段结束
    if (inSection && /^\s{2}clamshell:\s*(\S+)/.test(line)) {
      sectionLine = line.trim()
      break
    }
  }
} catch (e) {
  sectionLine = null
}
check('settings.yaml 含 caffeinate-watchdog 段且 clamshell=true', sectionLine === 'clamshell: true', '实际=' + JSON.stringify(sectionLine))

// 恢复用户原始设置
if (typeof settings0.enabled === 'boolean') {
  await api('setSettings', { enabled: settings0.enabled, idleSleep: settings0.idleSleep, displaySleep: settings0.displaySleep, clamshell: settings0.clamshell })
}

console.log('')
if (failures > 0) {
  console.error(`❌ ${failures} 项失败`)
  process.exit(1)
}
console.log('✅ 全部通过')
