window.__ModuleLoader__.load({
  id: 'dsh-chat-auto-width',
  factory() {
    const PLUGIN_ID = 'dsh-chat-auto-width'
    // The stylesheet targets DSH's internal width axis. These names are the
    // contract checked by scripts/dsh-compat.mjs and by the upstream watch.
    // If a future host removes them, fail safe: take down our stylesheet and
    // leave the host layout untouched instead of forcing a broken width.
    const CONVERSATION_SELECTOR = "[data-conversation-content][data-conversation-variant='main']"
    const HOST_WIDTH_VARS = [
      '--dsh-conversation-column-width',
      '--dsh-conversation-viewport-width',
    ]
    const PROBE_ATTEMPTS = 3
    // DSH's TurnNavigator rail (the clickable turn index on the left) is hidden
    // once the gutter on either side of the content column drops below 74px
    // (see TurnNavigator.module.css's @container rule for the main variant).
    // Keep 80px per side so the rail stays available while the transcript still
    // takes the remaining maximum width.
    const SIDE_GUTTER_PX = 80
    const WIDTH_RESERVE_PX = SIDE_GUTTER_PX * 2
    // The host panel-dock probe already reserves 32px of clearance beyond the
    // panel's own width; add the rest of the 80px rail gutter so docking the
    // session panel cannot push the rail below its 74px visibility threshold on
    // medium-width windows.
    const PANEL_DOCK_EXTRA_PX = SIDE_GUTTER_PX - 32

    function hostWidthAxisAvailable(element) {
      try {
        const computed = getComputedStyle(element)
        return HOST_WIDTH_VARS.every((name) => {
          const value = computed.getPropertyValue(name).trim()
          return value !== '' && value !== '0px'
        })
      } catch {
        return false
      }
    }

    const CSS = String.raw`
      /*
       * DSH 主会话自动最大宽度。
       *
       * 1. 只重算宿主自己的 resolved 宽度轴，让消息列、输入框、用户气泡和
       *    宽度把手下的所有派生值保持一致。窗口或侧栏变化时，宿主更新的
       *    --dsh-conversation-column-width / --dsh-conversation-viewport-width
       *    会直接驱动这里，无需 JS 监听。
       * 2. 不预留会话面板时，内容占据中心栏减去左右各 80px 后的全部宽度。
       *    这 80px 的侧边留白让宿主左侧的可点击会话目录（TurnNavigator）
       *    保持可见：单侧留白低于 74px 时宿主会隐藏它。会话面板停靠并设置
       *    --dsh-chat-end-reserve 时，从右侧可用空间中让出该预留值。
       * 3. 自动宽度在拖拽时不应表现成可拖动却拖不动：隐藏宿主的拖拽把手。
       * 4. 自动拉满后，宿主的探测会以为会话面板没有位置，导致关闭面板后
       *    再也无法停靠。这里让探测按“把内容收窄到最小 640px 后是否能容纳
       *    面板”来判断；窗口足够宽时点击面板按钮可正常停靠，停靠后由
       *    上面的 --dsh-chat-end-reserve 自动让出 348px，并额外保留 48px
       *    余量避免停靠后左侧目录轨道被压到 74px 以下。
       * 5. 会话面板入场/退场时，宿主会过渡 padding。宽度也以相同时间和
       *    曲线过渡，避免内容在过渡期间短暂溢出。
       */
      [data-conversation-content][data-conversation-variant='main'] {
        --dsh-chat-content-width-resolved: max(
          640px,
          min(
            calc(var(--dsh-conversation-column-width, 0px) - ${WIDTH_RESERVE_PX}px),
            calc(var(--dsh-conversation-viewport-width, 0px) - ${WIDTH_RESERVE_PX}px - var(--dsh-chat-end-reserve, 0px))
          )
        ) !important;
      }

      [data-conversation-content][data-conversation-variant='main'] [data-width-handle] {
        display: none !important;
      }

      [data-conversation-content][data-conversation-variant='main'] [data-session-panel-probe] {
        --dsh-session-panel-reserve-room: clamp(
          0px,
          calc(
            (
              round(nearest, 100cqw, 1px)
              - 640px
              - var(--dsh-composer-side-clearance, 16px)
              - 16px
              - ${PANEL_DOCK_EXTRA_PX}px
              - var(--panel-clear, 40px)
              - var(--panel-edge, 8px)
              - var(--panel-min-width, 300px)
            ) * 10000000 + 1px
          ),
          1px
        ) !important;
      }

      [data-conversation-content][data-conversation-variant='main']:has([data-session-panel-moving]) {
        transition: --dsh-chat-content-width-resolved 160ms cubic-bezier(0.4, 0, 0.2, 1);
      }
    `

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(() => {
          for (const existing of document.head.querySelectorAll(`style[data-plugin="${PLUGIN_ID}"]`)) existing.remove()
          const style = document.createElement('style')
          style.dataset.plugin = PLUGIN_ID
          style.textContent = CSS
          document.head.append(style)

          let settled = false
          let attempts = 0
          let frame = null
          let observer = null

          const stopMonitoring = () => {
            if (observer) {
              observer.disconnect()
              observer = null
            }
            if (frame !== null) {
              cancelAnimationFrame(frame)
              frame = null
            }
          }

          const inspect = () => {
            frame = null
            if (settled) return
            const element = document.querySelector(CONVERSATION_SELECTOR)
            if (!element) return
            if (hostWidthAxisAvailable(element)) {
              settled = true
              stopMonitoring()
              return
            }
            if (attempts < PROBE_ATTEMPTS) {
              attempts += 1
              schedule()
              return
            }
            settled = true
            stopMonitoring()
            style.remove()
            console.warn(`[${PLUGIN_ID}] DSH 的会话宽度变量（${HOST_WIDTH_VARS.join('、')}）不可用，已停用自动最大宽度样式并保留宿主原布局。请更新插件以适配新的 DSH 接口。`)
          }

          const schedule = () => {
            if (settled || frame !== null) return
            frame = requestAnimationFrame(inspect)
          }

          observer = new MutationObserver(() => schedule())
          observer.observe(document.documentElement, { childList: true, subtree: true })
          schedule()

          return () => {
            settled = true
            stopMonitoring()
            style.remove()
          }
        }, 'dsh-chat-auto-width stylesheet')
      },
    }
  },
})
