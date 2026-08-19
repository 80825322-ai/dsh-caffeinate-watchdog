# dsh-caffeinate-watchdog 常见问题

## 1. 重启 DSH web 后，我这个会话会不会消失？

**不会。**

DSH 的会话是持久化的：每个会话的完整记录（消息、工具调用、agent 状态）都保存在磁盘上，默认位置 `~/.dsh/sessions/`。重启 `dsh web` 进程只是让当前浏览器窗口的连接短暂断开：

1. 重启进程
2. 打开 DSH Web GUI
3. 在左侧边栏找到之前的会话，点开即可继续对话

会话历史、上下文、工作区关联都还在。本插件随 bundle 自动加载，重启后无需任何手动操作。

## 2. 设置会不会被重置？

**不会。** 开关值经宿主 settings 服务持久化到 `~/.dsh/settings.yaml`（跟随 `DSH_HOME` 环境变量）的 `caffeinate-watchdog:` 段：

- **插件加载**：持久化，随 DSH 每次启动自动加载
- **开关值**：持久化，重启后从 settings.yaml 恢复（总开关 / -i / -d / 合盖 四个值原样保留）

settings.yaml 中的配置段示例：
```yaml
caffeinate-watchdog:
  enabled: true
  idleSleep: true
  displaySleep: true
  clamshell: false
```

在设置页面改动任意开关后立即写入该文件。如需手动调整或备份，直接编辑这段 YAML 后重启 DSH 即可（改动经 `settings/updated` 事件被插件实时感知并生效）。

> **v0.2.x → v0.3.0 升级注意**：旧版本存独立文件 `~/.dsh/caffeinate-watchdog.json`，v0.3.0 起不再读取。升级后如需保留旧开关值，把旧 JSON 的四个键手动抄进 settings.yaml 的 `caffeinate-watchdog:` 段（详见 DESIGN.md「从 0.2.x 迁移」），确认后可删除旧文件。

> **实现说明**：插件用 schemastery schema 向宿主 settings 服务注册 `caffeinate-watchdog` 命名空间，读写走 `scope.get()` / `scope.update(patch)`——校验、落盘、revision 冲突语义均由宿主承担，与 dsh-better-sidebar 等插件同一套体系。settings 服务缺席的组合自动降级为内存默认值（功能可用、不持久化，启动日志有提示）。

## 3. 重启 DSH web 和「动态插件 caffe-1」是什么关系？

| 版本 | 位置 | 生命周期 |
|------|------|----------|
| 动态插件 `caffe-1`（会话内 cordis_define 创建） | 进程内存 | 进程重启后消失 |
| 永久包 `dsh-caffeinate-watchdog`（dsh plugin add 安装） | `~/.dsh/profiles/web/node_modules/` + bundle 列表 | 随 DSH 每次启动自动加载 |

功能一致，但**通信 API 不同**：

| API | 动态插件 | 永久包 |
|-----|---------|--------|
| Host↔Client | `harness.handle` + `host.call` | `ctx.webServer` HTTP 路由 + `fetch` |
| 设置读写 | 宿主 settings 服务（settings.yaml） | 同左（v0.3.0 起；schema 注册命名空间） |
| Client 格式 | 函数体（沙箱注入 React/host/styles） | `__ModuleLoader__.load` bundle |

> ⚠️ **不要**在永久包里用 `harness.handle` / `host.call`——会抛 `ReferenceError: harness is not defined`，导致**整个插件树加载失败**（曾因此踩坑，修复记录见 DESIGN.md 第 4/5 节）。

重启后动态插件消失，永久包接管，功能无缝衔接。


## 4. 锁屏会中断 agent 运行吗？

**锁屏本身不会**。macOS 锁屏后，后台进程（包括 DSH 的 Node.js 进程）继续运行。真正会中断 agent 的是**系统睡眠**：

- 空闲睡眠：系统一段时间无操作后睡眠 → 由 `caffeinate -i` 阻止
- 显示器睡眠：屏幕自动关闭 → 由 `caffeinate -d` 阻止（-d 也间接防止屏幕锁定）
- 合盖睡眠：笔记本合盖触发 → `caffeinate` 无法突破，必须 `pmset disablesleep 1`（需 sudo）

所以这个插件的核心价值是**防空闲睡眠**，-d 和合盖是加强选项。

## 5. 合盖运行需要什么前置条件？

1. **外接电源**：`pmset disablesleep 1` 通常需要插电才生效（有些机型电池模式也生效，视固件而定）
2. **sudo 免密**：插件用 `sudo -n pmset` 执行，需要先配置 `/etc/sudoers.d/dsh-caffeinate`
   - 设置页开启合盖后，如果未配置会自动提示一键配置
   - 也可以手动配置，见 README「合盖功能配置」
3. **外接显示器/键鼠**（可选）：合盖后如需继续操作，需要外接设备唤醒屏幕

## 6. 如何验证插件在工作？

```bash
# 1. 当有 agent 正在运行时（比如让 agent 跑一个长任务）：
pgrep -la caffeinate        # 应看到 caffeinate 进程
pmset -g assertions | grep caffeinate
# 应看到类似：
#   pid xxx(caffeinate): PreventUserIdleSystemSleep
#   pid xxx(caffeinate): PreventDisplaySleep

# 2. 所有 agent 空闲后：
pgrep -la caffeinate        # 应无输出（进程已被终止）

# 3. 合盖模式：
pmset -g | grep disablesleep   # 应为 1（启用）或 0（关闭）
```

## 7. 如何卸载？

```bash
dsh plugin --profile web remove dsh-caffeinate-watchdog
```

或手动：
```bash
cd ~/.dsh/profiles/web
pnpm remove dsh-caffeinate-watchdog
# 并手动从 package.json 的 dsh.profile.bundles 数组中删掉 "dsh-caffeinate-watchdog"
```

卸载后重启 DSH web 生效。若之前配置过 sudoers，可顺手清理：
```bash
sudo rm /etc/sudoers.d/dsh-caffeinate
```

## 8. 在非 macOS 上会怎样？

`caffeinate` / `pmset` 是 macOS 内置命令，非 macOS 环境（Windows/Linux）下 spawn 会失败，插件只会记录错误日志（`caffeinate spawn failed (pid=-1)`），不会崩溃，也不影响其他功能。本插件仅 macOS 有意义。

## 9. 会不会和其他「防休眠」方案冲突？

不会造成冲突。`caffeinate` 的电源断言是**可叠加**的（IOKit 断言计数机制），其他工具（如 Amphetamine、caffeinate 手动命令）与插件可以共存。插件停止时只会释放自己创建的断言。

## 10. 插件停止/更新时会不会残留 caffeinate 进程？

**不会。** 插件在 `ctx.effect()` 清理钩子里：
- 移除所有事件监听器
- 终止 caffeinate 进程（`terminate()`，SIGTERM → 3s → SIGKILL）
- 若合盖模式已启用，执行 `pmset disablesleep 0` 恢复

即使 caffeinate 意外退出，插件也会检测到并在仍有 agent 运行时自动重启。
