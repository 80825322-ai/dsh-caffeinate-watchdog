# dsh-caffeinate-watchdog 设计文档

## 背景

macOS 在长时间无操作后会进入空闲睡眠，导致正在运行的 DSH agent 任务被中断（网络断开、进程挂起、会话超时）。锁屏本身不中断进程，但**系统睡眠**会。本插件在 agent 活跃期间自动创建电源管理断言，防止系统睡眠；agent 全部空闲后自动释放。

`caffeinate` 是 macOS 内置工具（OS X 10.8+），通过创建 IOKit 电源断言阻止睡眠，无需安装、无需管理员权限。但 `caffeinate` 无法突破**合盖睡眠**（硬件级），需要 `pmset disablesleep 1`（需 root）。

## 架构

```
┌────────────────────────────────────────────────────────┐
│                     DSH 宿主进程 (Node.js)              │
│                                                        │
│  Host 面 (index.mjs)                                   │
│  ├─ 监听 agent/status, agent/disposed 事件              │
│  ├─ 维护 runningAgents 集合（正在运行的 agent）          │
│  ├─ 60s 定时安全检查，与实际 agent 列表对账              │
│  ├─ spawn/terminate caffeinate 子进程                   │
│  ├─ sudo -n pmset 合盖模式控制                          │
│  └─ webServer HTTP 路由 /caffeinate/api/*（供 Client）  │
│                       ▲                                │
│              fetch('/caffeinate/api/...')               │
│                       ▼                                │
│  Client 面 (client.mjs)  【__ModuleLoader__ bundle】    │
│  └─ settings.section 插槽注册「防休眠看门狗」设置页       │
│     ├─ 4 个开关（总开关 / -i / -d / 合盖）               │
│     ├─ sudoers 一键配置按钮                             │
│     └─ 实时状态面板（5s 轮询）                           │
└────────────────────────────────────────────────────────┘
```

## 关键技术点

### 1. Agent 状态跟踪

- 事件 `agent/status`（mode: emit）：`{ agent, status: 'idle' | 'running' }`
  - status → `running`：加入 runningAgents 集合
  - status → `idle`：移出集合
- 事件 `agent/disposed`：agent 离开注册表，清理集合
- 初始状态：`agents.list()` 枚举当前所有 agent 的 status
- 兜底：60s 定时器对账，修正事件丢失/竞态造成的漂移

### 2. caffeinate 生命周期

```js
// 启动（仅当有 agent 运行 且 有启用的 flag）
argv = ['caffeinate'] + (idleSleep ? ['-i'] : []) + (displaySleep ? ['-d'] : [])
handle = ctx.subprocess.spawn({ argv, stdio: { stdin:'ignore', stdout:'inherit', stderr:'inherit' } })

// 停止
handle.terminate()  // SIGTERM → graceMs(3s) → SIGKILL 的树级清理
```

- 幂等保护：`caffeinateHandle !== null && currentFlags === flags` 时跳过重启
- flag 变更时先停后启（重启进程应用新参数）
- 意外退出检测：`handle.done` promise 触发后检查是否仍需要（`shouldRun()`），需要则自动重启

### 3. 合盖模式（pmset）

```js
// 启用（合盖不睡眠）
sudo -n /usr/bin/pmset -a disablesleep 1
// 关闭
sudo -n /usr/bin/pmset -a disablesleep 0
```

- 使用 `sudo -n`（非交互）——需要先配置 sudoers 免密
- 检查是否已配置：`sudo -n /usr/bin/pmset -g` 退出码 0 = 已配置
- 配置 sudoers：osascript 弹系统密码框提权写入 `/etc/sudoers.d/dsh-caffeinate`：
  ```
  <user> ALL=(root) NOPASSWD: /usr/bin/pmset
  ```
  仅放行 pmset 一条命令，最小权限

### 4. 设置与通信

- 设置值（enabled / idleSleep / displaySleep / clamshell）持久化到 `~/.dsh/caffeinate-watchdog.json`
  - 启动时 `loadSettings()` 读取（文件缺失/损坏时回退默认值）
  - `setSettings` 变更时 `saveSettings()` 同步写盘（0600 权限）
  - 路径跟随 `DSH_HOME` 环境变量，默认 `<home>/.dsh/`
- **普通插件通信模式**（非动态插件！）：
  - Host 面：`ctx.webServer.register()` 注册 `/caffeinate/api/*` HTTP 路由
  - Client 面：`fetch('/caffeinate/api/<method>')` 调用（POST + JSON body）
  - ⚠️ **不能用** `harness.handle` / `host.call`——那是动态 Cordis 插件（cordis_define 创建）专用 API，普通挂载插件没有 `harness` 全局，引用会导致整个插件树加载失败
  - 方法：`getSettings` / `setSettings` / `getStatus` / `checkSudoers` / `setupSudoers`
- Client UI 每 5s 轮询 getStatus 刷新状态面板

### 5. Client bundle 格式

普通插件的 client 面是**预构建 bundle**，必须调用 `window.__ModuleLoader__.load({ id, factory })` 注册（不能是纯 `export default` ESM）：

```js
window.__ModuleLoader__.load({ id: 'dsh-caffeinate-watchdog', factory: (require) => {
  var import_react = require('react')
  function apply(ctx) { /* ctx.get('slots') ... */ }
  module.exports = { name, inject, apply }
  return module.exports
} })
```

- `id` 必须等于包名（client-modules graph row key）
- `require('react')` 获取 React（`import_react.default.createElement`）
- CSS 用 `document.createElement('style')` 手动插入（`styles.insert` 是动态插件专用）
- `setInterval` 等浏览器全局在普通 bundle 中可用（无沙箱限制）

### 6. 生命周期管理

- 所有监听器、定时器、HTTP 路由、子进程全部纳入 `ctx.effect()` 清理钩子
- 插件停止/更新时：移除监听器 → 终止 caffeinate → pmset disablesleep 0 恢复
- 无任何进程级残留（子进程是 DSH subprocess 服务的树级管理）

## 目录结构

```
dsh-caffeinate-watchdog/
├── package.json       # 包描述 + exports + dsh bundle/client 声明
├── index.mjs          # Host 面：事件监听、caffeinate/pmset 管理、RPC
├── client.mjs         # Client 面：设置页面 UI
├── cordis.patch.yml   # bundle insert 声明（挂到宿主组合）
├── README.md          # 快速上手
└── docs/
    ├── FAQ.md         # 常见问题（会话持久化、设置重置、卸载等）
    └── DESIGN.md      # 本文档
```

## 安装与加载

```bash
dsh plugin --profile web add /path/to/dsh-caffeinate-watchdog
```

- `dsh plugin add` = 把包链接进 `~/.dsh/profiles/web/node_modules/` + 加入 `package.json` 的 `dependencies` 和 `dsh.profile.bundles`
- bundle 加载时应用 `cordis.patch.yml` 的 insert，把插件行挂入宿主组合
- Client 面经 `dsh.client` 声明，由 DSH web 模块系统加载进浏览器
- **重启 DSH web 后生效**；作为 bundle 的一部分，插件每次启动自动加载，无需审批

## 限制与安全

1. 仅 macOS（caffeinate/pmset 为 macOS 内置）
2. 合盖模式需外接电源 + sudo 免密
3. sudoers 规则仅限 `/usr/bin/pmset`，最小权限
4. 设置持久化到 `~/.dsh/caffeinate-watchdog.json`（0600 权限，仅当前用户可读写）
5. `-d` 会保持屏幕常亮，长时间无人值守会加速 OLED 老化（LCD 无影响），按需开启
