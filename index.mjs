// index.mjs — dsh-caffeinate-watchdog 宿主面
//
// 职责：
//   1. 监听 agent/status 事件，跟踪所有 agent 的运行/空闲状态
//   2. 当有 agent 运行时，按设置自动启动 caffeinate -i/-d 防止 macOS 休眠/锁屏
//   3. 当所有 agent 空闲时，自动终止 caffeinate 释放电源断言
//   4. 可选合盖不睡眠：通过 sudo pmset disablesleep 实现（需 sudoers 免密配置）
//   5. caffeinate 意外退出时自动重启；每 60 秒安全检查修正状态漂移
//   6. 通过 webServer HTTP 路由提供设置读写/状态查询接口（Client 用 fetch 调用）
//   7. 设置持久化：写入 <DSH_HOME>/caffeinate-watchdog.json，重启后恢复
//
// 注意：本文件是【普通 Cordis 插件】（通过 dsh plugin add 挂载），
// 不能使用动态插件专用 API（harness / host.call）。Host↔Client 通信
// 采用 webServer HTTP 路由 + fetch 模式（同 dsh-sidebar-qa）。
//
// 仅 macOS 有效（caffeinate / pmset 是 macOS 内置命令）。

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { homedir } from 'node:os'

const DEFAULTS = { enabled: true, idleSleep: true, displaySleep: true, clamshell: false }
const CONFIG_PATH = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'caffeinate-watchdog.json')

function loadSettings() {
  try {
    const raw = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'))
    return { ...DEFAULTS, ...(raw && typeof raw === 'object' ? raw : {}) }
  } catch {
    return { ...DEFAULTS }
  }
}

function saveSettings(settings) {
  try {
    mkdirSync(dirname(CONFIG_PATH), { recursive: true })
    writeFileSync(CONFIG_PATH, JSON.stringify(settings, null, 2), { mode: 0o600 })
  } catch (e) {
    console.log('[caffeinate-watchdog] config save failed: ' + (e && e.message || String(e)))
  }
}

export default {
  inject: ['subprocess', 'agents', 'timer', 'webServer'],
  apply(ctx) {
    var settings = loadSettings()

    var runningAgents = new Set()
    var caffeinateHandle = null
    var currentFlags = ''
    var clamshellActive = false
    var disposed = false

    function log(msg) {
      console.log('[caffeinate-watchdog] ' + msg)
    }

    function buildFlags() {
      var flags = []
      if (settings.idleSleep) flags.push('-i')
      if (settings.displaySleep) flags.push('-d')
      return flags.join(' ')
    }

    function shouldRun() {
      return settings.enabled && runningAgents.size > 0
    }

    function startCaffeinate() {
      if (disposed) return
      var flags = buildFlags()
      if (flags === '') return
      if (caffeinateHandle !== null && currentFlags === flags) return
      if (caffeinateHandle !== null) {
        stopCaffeinate()
      }
      try {
        var argv = ['caffeinate']
        if (settings.idleSleep) argv.push('-i')
        if (settings.displaySleep) argv.push('-d')
        var handle = ctx.subprocess.spawn({
          argv: argv,
          cwd: '/tmp',
          stdio: { stdin: 'ignore', stdout: 'inherit', stderr: 'inherit' },
          graceMs: 3000,
        })
        if (handle.pid === -1) {
          log('ERROR: caffeinate spawn failed (pid=-1) — not on macOS?')
          return
        }
        caffeinateHandle = handle
        currentFlags = flags
        log('caffeinate started (pid=' + handle.pid + ') flags=[' + flags + '] ' + runningAgents.size + ' agent(s) active')
        handle.done.then(function () {
          if (caffeinateHandle === handle && !disposed) {
            log('caffeinate exited unexpectedly (pid=' + handle.pid + ')')
            caffeinateHandle = null
            currentFlags = ''
            if (shouldRun()) {
              log('restarting caffeinate')
              startCaffeinate()
            }
          }
        }).catch(function (err) {
          if (caffeinateHandle === handle) {
            caffeinateHandle = null
            currentFlags = ''
          }
          log('caffeinate error: ' + (err && err.message || String(err)))
        })
      } catch (e) {
        log('error spawning caffeinate: ' + (e && e.message || String(e)))
      }
    }

    function stopCaffeinate() {
      if (caffeinateHandle === null) return
      var handle = caffeinateHandle
      caffeinateHandle = null
      currentFlags = ''
      try {
        handle.terminate()
        log('caffeinate stopped (pid=' + handle.pid + ')')
      } catch (e) {}
    }

    async function runCmd(argv, timeoutMs) {
      try {
        var handle = ctx.subprocess.spawn({
          argv: argv,
          cwd: '/tmp',
          stdio: { stdin: 'ignore', stdout: { maxBytes: 8192 }, stderr: { maxBytes: 8192 } },
          graceMs: timeoutMs || 10000,
        })
        var outcome = await handle.done
        var stdout = ''
        var stderr = ''
        if (handle.collected && handle.collected.stdout) {
          stdout = handle.collected.stdout.readFrom(0).text
        }
        if (handle.collected && handle.collected.stderr) {
          stderr = handle.collected.stderr.readFrom(0).text
        }
        return { exitCode: outcome.exitCode, stdout: stdout, stderr: stderr }
      } catch (e) {
        return { exitCode: -1, stdout: '', stderr: (e && e.message || String(e)) }
      }
    }

    async function enableClamshell() {
      if (clamshellActive || disposed) return
      var r = await runCmd(['sudo', '-n', '/usr/bin/pmset', '-a', 'disablesleep', '1'], 10000)
      if (r.exitCode === 0) {
        clamshellActive = true
        log('clamshell mode enabled (pmset disablesleep 1)')
      } else {
        log('clamshell enable failed: ' + r.stderr.trim())
      }
    }

    async function disableClamshell() {
      if (!clamshellActive) return
      var r = await runCmd(['sudo', '-n', '/usr/bin/pmset', '-a', 'disablesleep', '0'], 10000)
      clamshellActive = false
      if (r.exitCode === 0) {
        log('clamshell mode disabled (pmset disablesleep 0)')
      } else {
        log('clamshell disable failed: ' + r.stderr.trim())
      }
    }

    function syncAll() {
      if (!shouldRun()) {
        stopCaffeinate()
        if (clamshellActive) disableClamshell()
        return
      }
      startCaffeinate()
      if (settings.clamshell && !clamshellActive) {
        enableClamshell()
      } else if (!settings.clamshell && clamshellActive) {
        disableClamshell()
      }
    }

    function shortId(id) {
      return typeof id === 'string' ? id.slice(0, 8) : String(id)
    }

    // --- initial state ---
    try {
      var list = ctx.agents.list()
      for (var i = 0; i < list.length; i++) {
        if (list[i].status === 'running') runningAgents.add(list[i].id)
      }
      log('init: ' + runningAgents.size + ' running / ' + list.length + ' total')
    } catch (e) {
      log('init error: ' + (e && e.message || String(e)))
    }
    syncAll()

    // --- event listeners + timer ---
    var disposers = []
    disposers.push(ctx.on('agent/status', function (payload) {
      var id = payload.agent.id
      var st = payload.status
      if (st === 'running') {
        if (!runningAgents.has(id)) {
          runningAgents.add(id)
          log('agent ' + shortId(id) + ' → running (' + runningAgents.size + ' active)')
        }
      } else if (st === 'idle') {
        if (runningAgents.has(id)) {
          runningAgents.delete(id)
          log('agent ' + shortId(id) + ' → idle (' + runningAgents.size + ' active)')
        }
      }
      syncAll()
    }))

    disposers.push(ctx.on('agent/disposed', function (payload) {
      var id = payload.agent.id
      if (runningAgents.has(id)) {
        runningAgents.delete(id)
        log('agent ' + shortId(id) + ' disposed (' + runningAgents.size + ' active)')
        syncAll()
      }
    }))

    // periodic safety check every 60s
    disposers.push(ctx.timer.interval(function () {
      if (disposed) return
      try {
        var list = ctx.agents.list()
        var actual = new Set()
        for (var i = 0; i < list.length; i++) {
          if (list[i].status === 'running') actual.add(list[i].id)
        }
        var changed = false
        runningAgents.forEach(function (id) {
          if (!actual.has(id)) { runningAgents.delete(id); changed = true }
        })
        actual.forEach(function (id) {
          if (!runningAgents.has(id)) { runningAgents.add(id); changed = true }
        })
        if (changed) {
          log('safety check: adjusted to ' + runningAgents.size + ' active')
          syncAll()
        }
      } catch (e) {}
    }, 60000))

    // --- HTTP API (普通插件模式：webServer 路由 + fetch) ---
    function sendJson(res, code, data) {
      try {
        res.writeHead(code, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(data))
      } catch (e) {}
    }

    function readBody(req, cb) {
      var chunks = []
      req.on('data', function (c) { chunks.push(c) })
      req.on('end', function () {
        var raw = Buffer.concat(chunks).toString('utf8')
        var parsed = null
        try { parsed = raw ? JSON.parse(raw) : null } catch (e) { parsed = null }
        cb(parsed)
      })
      req.on('error', function () { cb(null) })
    }

    disposers.push(ctx.webServer.register({
      kind: 'prefix',
      path: '/caffeinate/api',
      handler: async function (req, res) {
        var url = req.url || ''
        var method = url.slice('/caffeinate/api/'.length).split('?')[0]
        try {
          if (method === 'getSettings') {
            sendJson(res, 200, { enabled: settings.enabled, idleSleep: settings.idleSleep, displaySleep: settings.displaySleep, clamshell: settings.clamshell })
          } else if (method === 'setSettings') {
            readBody(req, function (args) {
              var prev = JSON.stringify(settings)
              if (args && typeof args.enabled === 'boolean') settings.enabled = args.enabled
              if (args && typeof args.idleSleep === 'boolean') settings.idleSleep = args.idleSleep
              if (args && typeof args.displaySleep === 'boolean') settings.displaySleep = args.displaySleep
              if (args && typeof args.clamshell === 'boolean') settings.clamshell = args.clamshell
              if (JSON.stringify(settings) !== prev) {
                log('settings updated: ' + JSON.stringify(settings))
                saveSettings(settings)
                syncAll()
              }
              sendJson(res, 200, { enabled: settings.enabled, idleSleep: settings.idleSleep, displaySleep: settings.displaySleep, clamshell: settings.clamshell })
            })
          } else if (method === 'getStatus') {
            sendJson(res, 200, {
              caffeinateActive: caffeinateHandle !== null,
              caffeinatePid: caffeinateHandle ? caffeinateHandle.pid : null,
              caffeinateFlags: currentFlags,
              clamshellActive: clamshellActive,
              runningAgents: runningAgents.size,
              configPath: CONFIG_PATH,
            })
          } else if (method === 'checkSudoers') {
            var r = await runCmd(['sudo', '-n', '/usr/bin/pmset', '-g'], 5000)
            sendJson(res, 200, { configured: r.exitCode === 0, error: r.stderr.trim() })
          } else if (method === 'setupSudoers') {
            var script = 'echo "' + process.env.USER + ' ALL=(root) NOPASSWD: /usr/bin/pmset" > /etc/sudoers.d/dsh-caffeinate && chmod 0440 /etc/sudoers.d/dsh-caffeinate'
            var r = await runCmd(['osascript', '-e', 'do shell script "' + script.replace(/"/g, '\\"') + '" with administrator privileges'], 60000)
            sendJson(res, 200, { success: r.exitCode === 0, error: r.stderr.trim() })
          } else {
            sendJson(res, 404, { error: 'unknown method: ' + method })
          }
        } catch (e) {
          sendJson(res, 500, { error: (e && e.message) || String(e) })
        }
      },
    }))

    // --- cleanup ---
    ctx.effect(function () {
      return function () {
        disposed = true
        for (var i = 0; i < disposers.length; i++) {
          try { disposers[i]() } catch (e) {}
        }
        stopCaffeinate()
        if (clamshellActive) disableClamshell()
        log('plugin stopped')
      }
    })
  },
}
