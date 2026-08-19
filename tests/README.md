# 测试说明 — dsh-caffeinate-watchdog

## 背景教训（为什么有这个测试）

2026-08-18 一次 UI 事故：client bundle 渲染后**开关、状态徽章全部缺失**，但当时的
验证（语法检查 + mock 环境 apply 不抛错）却显示"通过"。

根因链：

1. `h()` helper 用 `createElement(type, props, children)` 只透传**一个**子元素，
   `SettingRow` 的 3 个子元素（图标/文字/开关）只剩图标渲染。
2. 旧验证脚本 mock 的 `createElement` 返回 `null`、**吞掉所有参数**，缺失完全不可见。
3. 只有真实 React 渲染才能暴露——最终靠浏览器 DOM 检查发现。

结论：**"能跑"不等于"渲染对"**。client 修改必须做真实渲染断言。

## 测试内容

### 1. Client 渲染测试 `client.client.spec.ts`（vitest + jsdom）

| 用例 | 验证点 |
|------|--------|
| 插件契约 | name / inject / apply 存在 |
| 总开关行 + 细化开关 | 折叠时 1 个开关；展开后 4 个（主+3 细化）、图标、文本抽查 |
| sudoers 提示 | clamshell 开 + sudoers 未配置时（展开区）显示「配置 sudo 免密」 |

### 2. Host 集成测试 `host-smoke.mjs`（Node 直接打 HTTP API）

覆盖**合盖/sudo 逻辑**（用户重点要求验证）：

| 用例 | 验证点 |
|------|--------|
| checkSudoers | `configured=true` + 无错误 |
| getStatus | `clamshellActive` 反映真实状态 |
| 开启合盖 | `setSettings clamshell=true` → pmset `SleepDisabled=1` |
| 关闭合盖 | `clamshell=false` → pmset `SleepDisabled=0` |
| 总开关联动 | `enabled=false` → 联动关闭合盖（`SleepDisabled=0`） |
| 恢复 | 重新开启后 `SleepDisabled=1` |
| settings 落盘（0.3.0+） | `settingsSource=settings:caffeinate-watchdog`；settings.yaml 出现 `caffeinate-watchdog:` 段且值一致 |

> 为什么 host 用集成测试而不是 vitest mock：合盖逻辑依赖 `shouldRun()`（需 agent 活跃）
> 和真实 subprocess，vitest mock 环境难还原；打真实 HTTP + 查真实 `pmset -g` 更可信。

### 3. settings 存储离线测试 `settings-offline.mjs`（真实 Cordis runtime，无需 DSH 运行）

覆盖 **v0.3.0 存储切换**（宿主 settings 命名空间）：

| 用例 | 验证点 |
|------|--------|
| A. 注册与默认值 | settings 服务在场时 `register('caffeinate-watchdog')` 成功，`getSettings` 返回 schema 默认值 |
| B. 落盘 | `setSettings` → `scope.update` → 临时 settings.yaml 出现 `caffeinate-watchdog:` 段且值一致；`settingsSource=settings:caffeinate-watchdog` |
| C. 外部变更同步 | provider 层 `publish` 外部改动 → `scope.watch` 触发 → 插件内存跟随（getSettings 反映新值） |
| D. 缺席降级 | `ctx.get('settings')=undefined` 时回退内存默认值不崩，`setSettings` 仅改内存，`settingsSource=memory` |

> 测试环境是**真实** harness 的 Cordis Context + 真实 `SettingsProvider` 基类（自定义文件
> provider 子类做 load/persist/publish），不是 mock——校验、revision、watch 语义都走宿主真代码。
> 已做突变验证：把 `scope.update` 换成裸内存赋值后测试崩溃拦截，恢复后全绿。

## 如何运行

### Client 渲染测试（需 DSH repo 测试基建）

依赖 vitest + react + jsdom + @testing-library/react，用 DSH repo 的测试基建
（其 `packages/client/ui-primitives` 已有完整 react 测试环境）：

```bash
# 1. 把测试复制到 repo 测试目录
cp tests/client.client.spec.ts /Users/wuchunhua/code/deepseek-harness/packages/client/ui-primitives/tests/caffeinate-watchdog.client.spec.ts

# 2. 运行
cd /Users/wuchunhua/code/deepseek-harness
npx vitest run packages/client/ui-primitives/tests/caffeinate-watchdog.client.spec.ts

# 3. 跑完可清理 repo 副本（插件包 tests/ 是源）
rm packages/client/ui-primitives/tests/caffeinate-watchdog.client.spec.ts
```

### Host 集成测试（需 DSH web 运行中）

```bash
node tests/host-smoke.mjs
```

会真实切换 pmset disablesleep 并验证，结束后恢复默认（合盖开启）。

### settings 存储离线测试（无需 DSH 运行，用 harness 真实 Cordis/settings）

```bash
pnpm install   # 首次需装 schemastery
node tests/settings-offline.mjs
```

## 突变测试（验证测试有效性）

修改 client.mjs 的 `h()` 为旧 bug 版本（只透传一个子元素），测试应立刻失败
（`expected +0 to be 4`）。恢复正确版本后测试重新通过——证明测试能捕获该类回归。

## 测试环境细节

- client.mjs 在 `window.__ModuleLoader__.load({ id, factory })` 里运行，
  测试用 `node:vm` 提取 `factory`，注入 sandbox 的 `document` / `fetch` / `__ModuleLoader__`。
- **fetch 必须注入 sandbox**（client.mjs 在 vm 里运行，用的是 sandbox 的 fetch 而非测试全局）。
- primitives 用最小桩（Proxy 渲染 `data-primitive` 标记元素），聚焦结构完整性；
  组件视觉（token 配色）由官方 primitives 保证，不在此测试范围。
