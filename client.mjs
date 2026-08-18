// client.mjs — dsh-caffeinate-watchdog 浏览器面（普通插件 bundle 格式）
//
// 设计（2026-08-18 按用户建议重构）：
//   防休眠看门狗一般只设置一次，因此：
//   - 主入口放在【通用设置】一行：「运行时防止系统休眠」+ 总开关
//   - 细化选项（防空闲睡眠 -i / 防显示器 -d / 合盖 pmset）收纳在展开区
//     （DisclosureRow，默认折叠）——只有需要精细设置的人才展开
//   - 不再占用独立设置页（settings.section）
//
// 组件与样式规范：
//   - 组件用 @deepseek-ai/dsh-client-ui-primitives（Button/DisclosureRow/Pill/StateDot/图标）
//   - 颜色/字体/动效一律用 var(--dsw-*) 主题 token，自动适配浅/深色
//   - 不硬编码颜色
//
// 格式：window.__ModuleLoader__.load 注册；React 与 primitives 来自 require()；
// Host 通信用 fetch 调用 webServer HTTP 路由（普通插件模式）。

window.__ModuleLoader__.load({ id: 'dsh-caffeinate-watchdog', factory: (require) => {
  var module = { exports: {} }
  var exports = module.exports
  var import_react = require('react')
  var primitives = require('@deepseek-ai/dsh-client-ui-primitives')

  var name = 'dsh-caffeinate-watchdog'
  var inject = ['slots']

  var h = function (type, props) {
    var children = Array.prototype.slice.call(arguments, 2)
    return import_react.default.createElement.apply(import_react.default, [type, props].concat(children))
  }

  // 仅用 --dsw-* token 做布局增强（组件视觉由 primitives 承担）
  var CSS = `
    /* 行布局：图标+文字靠左紧贴，开关用 margin-left:auto 推到右边缘 */
    .caf-row { display: flex; align-items: center; gap: 8px; padding: 3px 0; }
    .caf-row + .caf-row { margin-top: 1px; }
    .caf-row-icon { width: 22px; height: 22px; border-radius: 6px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; color: var(--dsw-alias-label-secondary, inherit); }
    .caf-row-main { flex: 0 1 auto; min-width: 0; }
    .caf-title { font-size: 13px; font-weight: 500; color: var(--dsw-alias-label-primary, inherit); line-height: 1.3; }
    .caf-desc { font-size: 11.5px; color: var(--dsw-alias-label-secondary, inherit); margin-top: 1px; line-height: 1.4; }
    /* 开关统一右对齐（所有行同一竖线） */
    .caf-row .caf-toggle { margin-left: auto; }
    /* 细化设置：内缩但绝不溢出容器（padding + box-sizing） */
    .caf-detail { display: flex; flex-direction: column; gap: 1px; margin: 4px 0 0; padding-left: 30px; max-width: 100%; box-sizing: border-box; overflow: hidden; }
    /* 状态徽章：横排一行（紧凑） */
    .caf-status-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
    .caf-status-chip { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 999px; background: var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.06)); font-size: 11px; color: var(--dsw-alias-label-secondary, inherit); white-space: nowrap; }
    .caf-sudoers-alert { display: flex; flex-direction: column; gap: 10px; padding: 10px 12px; border-radius: 8px; border: 1px solid var(--dsw-alias-state-warn-primary, rgba(251,191,36,0.4)); background: var(--dsw-alias-state-warn-tertiary, rgba(251,191,36,0.08)); font-size: 12px; line-height: 1.5; color: var(--dsw-alias-label-secondary, inherit); margin-top: 10px; }
    .caf-error { font-size: 11.5px; color: var(--dsw-alias-state-error-primary, #f87171); }
    .caf-toggle { position: relative; width: 40px; height: 23px; border-radius: 12px; background: var(--dsw-alias-bg-layer-3, rgba(120,120,128,0.35)); cursor: pointer; transition: background 0.25s cubic-bezier(0.4,0,0.2,1), box-shadow 0.25s; flex-shrink: 0; border: none; padding: 0; box-shadow: inset 0 1px 2px rgba(0,0,0,0.25); }
    .caf-toggle.on { background: var(--dsw-alias-brand-primary, #3b82f6); box-shadow: inset 0 1px 2px rgba(0,0,0,0.15), 0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary, #3b82f6) 20%, transparent); }
    .caf-toggle-knob { position: absolute; top: 3px; left: 3px; width: 17px; height: 17px; border-radius: 50%; background: var(--dsw-alias-label-primary-inverted, #fff); transition: left 0.25s cubic-bezier(0.4,0,0.2,1), transform 0.15s; box-shadow: 0 1px 3px rgba(0,0,0,0.35); }
    .caf-toggle.on .caf-toggle-knob { left: 20px; }
    .caf-toggle:active .caf-toggle-knob { transform: scale(1.08); }
    .caf-toggle:disabled { opacity: 0.45; cursor: not-allowed; }
    .caf-loading { padding: 16px 0; text-align: center; color: var(--dsw-alias-label-secondary, inherit); font-size: 12.5px; }
  `

  function ensureStyles() {
    if (document.getElementById('caf-styles') !== null) return
    var el = document.createElement('style')
    el.id = 'caf-styles'
    el.textContent = CSS
    document.head.appendChild(el)
  }

  function api(method, body) {
    var opts = { method: 'POST', headers: { 'Content-Type': 'application/json' } }
    if (body !== undefined) opts.body = JSON.stringify(body)
    return fetch('/caffeinate/api/' + method, opts).then(function (r) {
      return r.json()
    }).catch(function (e) {
      return { error: (e && e.message) || String(e) }
    })
  }

  function Toggle(props) {
    return h('button', {
      className: 'caf-toggle' + (props.on ? ' on' : ''),
      disabled: props.disabled,
      onClick: props.onClick,
      'aria-label': props.label,
    }, h('span', { className: 'caf-toggle-knob' }))
  }

  // 细化开关行（-i / -d / 合盖）
  function DetailRow(props) {
    return h('div', { className: 'caf-row' + (props.disabled ? ' disabled' : '') },
      h('div', { className: 'caf-row-icon' }, props.icon),
      h('div', { className: 'caf-row-main' },
        h('div', { className: 'caf-title' }, props.label),
        props.desc ? h('div', { className: 'caf-desc' }, props.desc) : null,
      ),
      h(Toggle, { on: props.on, disabled: props.disabled, onClick: props.onClick, label: props.label })
    )
  }

  // 通用设置一行：总开关 + 细化（DisclosureRow 收纳）
  function CaffeinateRow(props) {
    ensureStyles()

    var s = import_react.default.useState(null)
    var settings = s[0]
    var setSettings = s[1]
    var st = import_react.default.useState(null)
    var status = st[0]
    var setStatus = st[1]
    var su = import_react.default.useState(null)
    var sudoers = su[0]
    var setSudoers = su[1]
    var busy = import_react.default.useState(false)
    var isBusy = busy[0]
    var setBusy = busy[1]
    var open = import_react.default.useState(false)
    var expanded = open[0]
    var setExpanded = open[1]

    import_react.default.useEffect(function () {
      api('getSettings').then(setSettings)
      api('getStatus').then(setStatus)
      api('checkSudoers').then(setSudoers)
      var dispose = setInterval(function () {
        api('getStatus').then(setStatus)
      }, 5000)
      return function () { clearInterval(dispose) }
    }, [])

    function update(patch) {
      setBusy(true)
      api('setSettings', patch).then(function (r) {
        setSettings(r)
        setBusy(false)
        api('getStatus').then(setStatus)
      })
    }

    function doSetupSudoers() {
      setBusy(true)
      api('setupSudoers').then(function (r) {
        if (r.success) {
          api('checkSudoers').then(function (sr) {
            setSudoers(sr)
            setBusy(false)
          })
        } else {
          setSudoers({ configured: false, error: r.error || 'Unknown error' })
          setBusy(false)
        }
      })
    }

    if (settings === null) {
      return h('div', { className: 'caf-loading' }, '加载中…')
    }

    var enabled = settings.enabled

    // 细化展开内容
    var detail = []
    detail.push(h(DetailRow, {
      key: 'idle', icon: h(primitives.IconDarkOutline16, { size: 14 }),
      label: '防空闲睡眠',
      desc: '阻止系统空闲睡眠（-i）',
      on: settings.idleSleep, disabled: isBusy || !enabled,
      onClick: function () { update({ idleSleep: !settings.idleSleep }) },
    }))
    detail.push(h(DetailRow, {
      key: 'display', icon: h(primitives.IconLightOutline16, { size: 14 }),
      label: '防显示器睡眠',
      desc: '阻止显示器睡眠/锁屏（-d）',
      on: settings.displaySleep, disabled: isBusy || !enabled,
      onClick: function () { update({ displaySleep: !settings.displaySleep }) },
    }))
    detail.push(h(DetailRow, {
      key: 'clamshell', icon: h(primitives.IconFullscreenOutline16, { size: 14 }),
      label: '合盖不睡眠',
      desc: '合盖也保持运行（pmset，需 sudo）',
      on: settings.clamshell, disabled: isBusy || !enabled,
      onClick: function () { update({ clamshell: !settings.clamshell }) },
    }))

    // sudoers 提示（合盖开但未配置）
    if (settings.clamshell && sudoers !== null && !sudoers.configured) {
      detail.push(h('div', { key: 'alert', className: 'caf-sudoers-alert' },
        h('div', null, '合盖功能需要 sudo 免密权限。点击下方按钮配置（会弹出系统密码框）：'),
        h(primitives.Button, {
          variant: 'primary', size: 'sm',
          disabled: isBusy, onClick: doSetupSudoers,
        }, isBusy ? '配置中…' : '配置 sudo 免密'),
        sudoers.error ? h('div', { className: 'caf-error' }, sudoers.error) : null,
      ))
    }

    // 状态徽章（总开关开启时显示，帮助确认生效）—— 横排一行 chip
    if (enabled && status !== null) {
      var chips = []
      chips.push(h('span', { key: 'ca', className: 'caf-status-chip' },
        h(primitives.StateDot, { state: status.caffeinateActive ? 'done' : 'done', size: 8 }),
        status.caffeinateActive ? 'caffeinate 运行中' : 'caffeinate 未运行',
      ))
      chips.push(h('span', { key: 'cl', className: 'caf-status-chip' },
        h(primitives.StateDot, { state: status.clamshellActive ? 'warning' : 'done', size: 8 }),
        status.clamshellActive ? '合盖已启用' : '合盖未启用',
      ))
      chips.push(h('span', { key: 'ag', className: 'caf-status-chip' },
        h(primitives.StateDot, { state: status.runningAgents > 0 ? 'done' : 'done', size: 8 }),
        'Agent ' + status.runningAgents,
      ))
      if (sudoers !== null) {
        chips.push(h('span', { key: 'su', className: 'caf-status-chip' },
          h(primitives.StateDot, { state: sudoers.configured ? 'done' : 'done', size: 8 }),
          sudoers.configured ? 'sudo 已配置' : 'sudo 未配置',
        ))
      }
      detail.push(h('div', { key: 'status', className: 'caf-status-row' }, chips))
    }

    // 主行：图标 + 标题 + 总开关（紧凑，开关紧跟标题）
    var masterRow = h('div', { className: 'caf-row caf-master-row' },
      h('div', { className: 'caf-row-icon' }, h(primitives.IconSettingsOutline16, { size: 15 })),
      h('div', { className: 'caf-row-main' },
        h('div', { className: 'caf-title' }, '运行时防止系统休眠'),
        h('div', { className: 'caf-desc' }, '运行任务时让电脑保持唤醒状态'),
      ),
      h(Toggle, { on: enabled, disabled: isBusy, onClick: function () { update({ enabled: !enabled }) }, label: '启用防休眠看门狗' })
    )

    // 细化入口：DisclosureRow（仅总开关开启时可展开）
    var disclosure = h(primitives.DisclosureRow, {
      icon: h(primitives.IconSettingsOutline14, { size: 14 }),
      title: '精细化设置',
      open: expanded,
      expandable: enabled,
      expandOnRowClick: true,
      previewChevron: true,
      onToggle: function () { setExpanded(!expanded) },
      className: 'caf-detail',
    }, detail)

    return h('div', {},
      masterRow,
      disclosure,
    )
  }

  function apply(ctx) {
    var slots = ctx.get('slots')
    if (slots === undefined) return
    // 主入口：通用设置一行
    slots.inject('settings.general.item', function () {
      slots.register(
        { name: 'settings.general.item', id: 'caffeinate-watchdog', order: 30, label: '运行时防止系统休眠' },
        function (props) { return h(CaffeinateRow, props) }
      )
    })
  }

  module.exports = { name: name, inject: inject, apply: apply }
  return module.exports
} })
