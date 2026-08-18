// client.client.spec.ts — dsh-caffeinate-watchdog client bundle 渲染回归测试
//
// 目的：捕获"渲染结构缺失"类 bug（如 h() helper 丢弃多余子元素导致开关/徽章消失）。
// 背景教训：之前只做"语法检查 + mock 环境 apply 不抛错"的烟雾测试，
// mock 的 createElement 返回 null 吞掉所有参数，导致子元素丢失的 bug 完全不可见。
//
// 当前结构（2026-08-18 重构）：通用设置一行 = 总开关行 + DisclosureRow（细化设置）。
// 细化行默认折叠，展开后显示 3 个开关（-i/-d/合盖）+ 可选 sudoers 提示 + 状态徽章。
//
// 运行（在 DSH repo 根，复用其 vitest/react 测试基建）：
//   cp tests/client.client.spec.ts /Users/wuchunhua/code/deepseek-harness/packages/client/ui-primitives/tests/caffeinate-watchdog.client.spec.ts
//   cd /Users/wuchunhua/code/deepseek-harness
//   npx vitest run packages/client/ui-primitives/tests/caffeinate-watchdog.client.spec.ts

// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as React from 'react'
import { render, cleanup, waitFor, fireEvent } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

// 从 client.mjs（__ModuleLoader__.load 格式）提取 factory，复用真实组件代码
// fetchImpl 注入 sandbox（client.mjs 在 vm 里运行，用的是 sandbox 的 fetch 而非测试全局）
function loadClientFactory(fetchImpl) {
  const src = readFileSync('/Users/wuchunhua/Documents/日常工作目录/dsh-caffeinate-watchdog/client.mjs', 'utf8')
  let captured = null
  const sandbox = {
    window: {},
    document: {
      getElementById: () => null,
      createElement: (tag) => ({ id: '', textContent: '' }),
      head: { appendChild: () => {} },
    },
    fetch: fetchImpl || (() => Promise.resolve({ json: () => Promise.resolve({}) })),
    setInterval: () => 1,
    clearInterval: () => {},
    __ModuleLoader__: { load: (h) => { captured = h } },
  }
  sandbox.window.__ModuleLoader__ = sandbox.__ModuleLoader__
  const ctx = vm.createContext(sandbox)
  new vm.Script(src, { filename: 'client.mjs' }).runInContext(ctx)
  if (!captured) throw new Error('client.mjs 未调用 __ModuleLoader__.load')
  return captured.factory
}

// primitives 最小桩：渲染为带 data-primitive 标记的元素，保留 props.children。
// DisclosureRow 模拟真实行为：open 时渲染 children（含多子元素透传测试）。
function stubPrimitives() {
  const mk = (tag) => (props) => {
    const { children, ...rest } = props || {}
    return React.createElement(tag, { 'data-primitive': tag, ...rest }, children)
  }
  return new Proxy({}, {
    get: (_t, prop) => {
      const key = String(prop)
      if (key.startsWith('Icon')) return (iconProps) => React.createElement('svg', { 'data-icon': key, ...(iconProps || {}) })
      if (key === 'DisclosureRow') {
        return (props) => {
          const { open, children, onToggle, expandable, ...rest } = props || {}
          return React.createElement('div', { 'data-primitive': 'DisclosureRow', 'data-open': open || undefined, ...rest },
            React.createElement('div', {
              'data-disclosure-toggle': true,
              onClick: onToggle,
            }),
            open ? children : null,
          )
        }
      }
      return mk('div')
    },
  })
}

describe('dsh-caffeinate-watchdog client bundle', () => {
  afterEach(cleanup)

  it('exposes the plugin contract', () => {
    const factory = loadClientFactory()
    const mod = factory((spec) => {
      if (spec === 'react') return { default: React }
      if (spec === '@deepseek-ai/dsh-client-ui-primitives') return stubPrimitives()
      throw new Error('unexpected require: ' + spec)
    })
    expect(mod.name).toBe('dsh-caffeinate-watchdog')
    expect(mod.inject).toContain('slots')
    expect(typeof mod.apply).toBe('function')
  })

  it('renders master toggle row; expanding reveals 3 detail toggles + status (regression: h() multi-child bug)', async () => {
    const fetchMock = vi.fn((url) => {
      const method = String(url).split('/').pop()
      const data = {
        getSettings: { enabled: true, idleSleep: true, displaySleep: true, clamshell: false },
        getStatus: { caffeinateActive: true, caffeinatePid: 123, caffeinateFlags: '-i -d', clamshellActive: false, runningAgents: 1 },
        checkSudoers: { configured: true, error: '' },
      }[method] ?? { error: 'unknown' }
      return Promise.resolve({ json: () => Promise.resolve(data) })
    })
    const factory = loadClientFactory(fetchMock)
    const mod = factory((spec) => {
      if (spec === 'react') return { default: React }
      if (spec === '@deepseek-ai/dsh-client-ui-primitives') return stubPrimitives()
      throw new Error('unexpected require: ' + spec)
    })

    let renderFn = null
    const fakeSlots = {
      inject: (key, cb) => { cb(); return () => {} },
      register: (opts, fn) => { renderFn = fn; return () => {} },
    }
    mod.apply({ get: (n) => (n === 'slots' ? fakeSlots : undefined) })
    expect(renderFn).toBeTypeOf('function')

    const { container } = render(React.createElement(renderFn, {}))

    // 等异步加载完成
    await waitFor(() => {
      expect(container.querySelectorAll('.caf-toggle').length).toBeGreaterThan(0)
    })

    // ── 折叠态：只有主开关行（标题 + 总开关）──
    const masterText = container.textContent
    expect(masterText).toContain('运行时防止系统休眠')
    // 主行有一个 toggle（总开关）
    expect(container.querySelectorAll('.caf-toggle').length).toBe(1)
    // 图标
    expect(container.querySelectorAll('.caf-row-icon [data-icon]').length).toBe(1)

    // ── 展开细化设置 ──
    const disclosureToggle = container.querySelector('[data-disclosure-toggle]')
    expect(disclosureToggle).not.toBeNull()
    fireEvent.click(disclosureToggle)

    // 3 个细化开关（-i / -d / 合盖）+ 状态徽章出现
    expect(container.querySelectorAll('.caf-toggle').length).toBe(4) // 1 主 + 3 细化
    expect(container.textContent).toContain('防空闲睡眠')
    expect(container.textContent).toContain('防显示器睡眠')
    expect(container.textContent).toContain('合盖不睡眠')
    // 状态徽章（横排 chip，含 StateDot stub 标记）
    expect(container.querySelectorAll('.caf-status-chip').length).toBeGreaterThanOrEqual(3)
    expect(container.querySelectorAll('.caf-status-chip [data-primitive]').length).toBeGreaterThan(0)
    expect(container.textContent).toContain('caffeinate 运行中')
    expect(container.textContent).toContain('Agent 1')
  })

  it('shows sudoers alert (in expanded area) when clamshell on and sudoers not configured', async () => {
    const fetchMock = vi.fn((url) => {
      const method = String(url).split('/').pop()
      const data = {
        getSettings: { enabled: true, idleSleep: true, displaySleep: true, clamshell: true },
        getStatus: { caffeinateActive: true, caffeinatePid: 1, caffeinateFlags: '-i -d', clamshellActive: false, runningAgents: 0 },
        checkSudoers: { configured: false, error: 'not configured' },
      }[method] ?? { error: 'unknown' }
      return Promise.resolve({ json: () => Promise.resolve(data) })
    })
    const factory = loadClientFactory(fetchMock)
    const mod = factory((spec) => {
      if (spec === 'react') return { default: React }
      if (spec === '@deepseek-ai/dsh-client-ui-primitives') return stubPrimitives()
      throw new Error('unexpected require: ' + spec)
    })

    let renderFn = null
    const fakeSlots = {
      inject: (key, cb) => { cb(); return () => {} },
      register: (opts, fn) => { renderFn = fn; return () => {} },
    }
    mod.apply({ get: (n) => (n === 'slots' ? fakeSlots : undefined) })
    const { container } = render(React.createElement(renderFn, {}))

    // 等异步 + 展开
    await waitFor(() => {
      expect(container.querySelector('[data-disclosure-toggle]')).not.toBeNull()
    })
    fireEvent.click(container.querySelector('[data-disclosure-toggle]'))

    await waitFor(() => {
      expect(container.querySelector('.caf-sudoers-alert')).not.toBeNull()
    })
    expect(container.textContent).toContain('配置 sudo 免密')
  })
})
