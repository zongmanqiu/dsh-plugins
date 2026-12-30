window.__ModuleLoader__.load({
  id: 'dsh-combo-kit',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useRef, useMemo, useSyncExternalStore } = React
    const PLUGIN_ID = 'dsh-combo-kit'
    const RELEASE_INFO_KEY = `${PLUGIN_ID}:release-info`
    let catalogRowsCache = null
    let catalogCategoriesCache = {}
    let releaseInfoMemory = null
    function readReleaseInfo() {
      if (releaseInfoMemory) return releaseInfoMemory
      try {
        const raw = localStorage.getItem(RELEASE_INFO_KEY)
        releaseInfoMemory = raw ? JSON.parse(raw) : {}
        if (!releaseInfoMemory || typeof releaseInfoMemory !== 'object' || Array.isArray(releaseInfoMemory)) releaseInfoMemory = {}
      } catch {
        releaseInfoMemory = {}
      }
      return releaseInfoMemory
    }
    function saveReleaseInfo(info) {
      releaseInfoMemory = info
      try { localStorage.setItem(RELEASE_INFO_KEY, JSON.stringify(info)) } catch {}
    }
    function prepareCatalogRows(rows) {
      return rows.map(row => ({
        ...row,
        _search: [
          row.name,
          row.owner || '',
          row.spec || '',
          row.url || '',
          row.install || '',
          typeof row.description === 'string' ? row.description : '',
          row.description?.zh || '',
          row.description?.en || '',
        ].join(' ').toLowerCase(),
        _nameKey: String(row.name).toLowerCase(),
        _addedKey: String(row.added || ''),
      }))
    }
    const SOUND_OPTIONS = ['off', 'soft', 'chime', 'bell', 'urgent']
    const SOUND_LABELS = { off: '关闭', soft: '柔和', chime: '轻快', bell: '清脆', urgent: '急促' }
    const SOUND_DEFAULTS = { notifySoundDone: 'chime', notifySoundFailed: 'urgent', notifySoundAttention: 'bell' }
    const SOUND_FIELDS = { done: 'notifySoundDone', failed: 'notifySoundFailed', attention: 'notifySoundAttention' }
    const SOUND_VOLUME_RANGE = { min: 50, max: 200, default: 100 }
    const TITLEBAR_ATTR = 'data-dsh-combo-kit-titlebar-restart'
    const RESTART_ENV_URL = '/plugins/dsh-combo-kit/environment'
    const RESTART_URL = '/plugins/dsh-combo-kit/restart'
    const REFRESH_MARKER_KEY = `${PLUGIN_ID}:refresh-session`
    const REFRESH_MARKER_TTL_MS = 120000
    const REFRESH_DELAY_MS = 80
    const CONFIG_URL = (() => {
      try {
        return new URL('dsh-combo-kit/api/config', new URL('.', document.baseURI)).pathname
      } catch {
        return '/dsh-combo-kit/api/config'
      }
    })()

    function readRef(ref, fallback) {
      try {
        const value = ref !== null && typeof ref === 'object' && typeof ref.get === 'function' ? ref.get() : ref
        return value === undefined || value === null ? fallback : value
      } catch {
        return fallback
      }
    }

    function useSynced(ref, fallback) {
      const get = () => readRef(ref, fallback)
      const subscribe = (listener) => {
        if (ref === null || typeof ref !== 'object' || typeof ref.subscribe !== 'function') return () => {}
        const dispose = ref.subscribe(listener)
        return typeof dispose === 'function' ? dispose : () => {}
      }
      return useSyncExternalStore(subscribe, get, get)
    }

    function statusEntries(snapshot) {
      if (snapshot === null || snapshot === undefined) return []
      if (snapshot instanceof Map) return [...snapshot.entries()]
      if (typeof snapshot[Symbol.iterator] === 'function') {
        try { return [...snapshot] } catch {}
      }
      if (typeof snapshot === 'object') return Object.entries(snapshot)
      return []
    }

    function pendingKey(status) {
      const pending = status?.pendingInteraction
      if (!pending) return null
      return String(pending.key ?? pending.kind ?? 'pending')
    }

    /**
     * Pure state machine for scenario sounds. A null state establishes a baseline with no sounds.
     * Returns the events for one snapshot transition and the state to use for the next one.
     */
    function computeSoundTransitions(state, snapshot) {
      const initial = state === null || state === undefined || typeof state.sessions !== 'object'
      const previous = initial ? null : state.sessions
      const sessions = {}
      const events = []
      for (const [sessionId, value] of statusEntries(snapshot)) {
        const status = value ?? {}
        const next = {
          attentionKey: pendingKey(status),
          unread: Boolean(status.completionUnread),
          failed: Boolean(status.completionFailed),
        }
        sessions[sessionId] = next
        if (initial) continue
        const before = previous[sessionId] ?? { attentionKey: null, unread: false, failed: false }
        let event = null
        if (next.attentionKey !== null && next.attentionKey !== before.attentionKey) event = 'attention'
        else if (next.unread && !before.unread) event = next.failed ? 'failed' : 'done'
        if (event !== null) events.push({ kind: event, sessionId })
      }
      return { state: { sessions }, events }
    }

    // Raised ~2.5x from the original 0.05–0.07 peak so 100% is clearly audible;
    // 200% still peaks around 0.35, well below clipping.
    const SOUND_CUES = {
      soft: [
        { freq: 523.25, at: 0, dur: 0.18, type: 'sine', volume: 0.15 },
        { freq: 659.25, at: 0.16, dur: 0.24, type: 'sine', volume: 0.15 },
      ],
      chime: [
        { freq: 783.99, at: 0, dur: 0.12, type: 'triangle', volume: 0.125 },
        { freq: 987.77, at: 0.13, dur: 0.12, type: 'triangle', volume: 0.125 },
        { freq: 1318.51, at: 0.26, dur: 0.22, type: 'triangle', volume: 0.15 },
      ],
      bell: [
        { freq: 1567.98, at: 0, dur: 0.32, type: 'sine', volume: 0.15 },
        { freq: 2093, at: 0, dur: 0.12, type: 'sine', volume: 0.05 },
      ],
      urgent: [
        { freq: 880, at: 0, dur: 0.07, type: 'triangle', volume: 0.15 },
        { freq: 880, at: 0.1, dur: 0.07, type: 'triangle', volume: 0.15 },
        { freq: 880, at: 0.2, dur: 0.07, type: 'triangle', volume: 0.15 },
        { freq: 1174.66, at: 0.31, dur: 0.16, type: 'triangle', volume: 0.175 },
      ],
    }

    function soundVolumeMultiplier(value) {
      const numeric = Number(value)
      const percent = Number.isFinite(numeric) ? numeric : SOUND_VOLUME_RANGE.default
      return Math.min(SOUND_VOLUME_RANGE.max, Math.max(SOUND_VOLUME_RANGE.min, percent)) / 100
    }

    function createSoundPlayer(getVolume) {
      let audio = null
      let parkTimer = null
      let disposed = false
      const AudioCtor = typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : undefined
      const ensureAudio = () => {
        if (disposed || audio || typeof AudioCtor !== 'function') return audio
        try {
          audio = new AudioCtor()
        } catch {
          audio = null
        }
        return audio
      }
      const gesture = () => {
        const current = ensureAudio()
        if (current && current.state === 'suspended') {
          try { void current.resume().catch(() => {}) } catch {}
        }
      }
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('pointerdown', gesture, { capture: true, passive: true })
        window.addEventListener('keydown', gesture, { capture: true, passive: true })
      }
      const play = (choice) => {
        const cue = SOUND_CUES[choice]
        if (!cue || disposed) return
        const current = ensureAudio()
        if (!current) return
        const multiplier = soundVolumeMultiplier(typeof getVolume === 'function' ? getVolume() : getVolume)
        try {
          if (current.state === 'suspended') void current.resume().catch(() => {})
          const origin = current.currentTime + 0.02
          let end = origin
          for (const note of cue) {
            const at = origin + note.at
            const until = at + note.dur
            end = Math.max(end, until)
            const oscillator = current.createOscillator()
            const gain = current.createGain()
            oscillator.type = note.type || 'sine'
            oscillator.frequency.setValueAtTime(note.freq, at)
            gain.gain.setValueAtTime(0.0001, at)
            gain.gain.exponentialRampToValueAtTime(Math.min(0.9, Math.max(0.0002, (note.volume ?? 0.15) * multiplier)), at + 0.015)
            gain.gain.exponentialRampToValueAtTime(0.0001, until)
            oscillator.connect(gain)
            gain.connect(current.destination)
            oscillator.start(at)
            oscillator.stop(until + 0.02)
          }
          if (parkTimer) clearTimeout(parkTimer)
          parkTimer = setTimeout(() => {
            parkTimer = null
            if (!disposed && audio && audio.state === 'running') {
              try { void audio.suspend().catch(() => {}) } catch {}
            }
          }, Math.max(250, (end - current.currentTime + 0.35) * 1000))
        } catch {}
      }
      return {
        play,
        dispose() {
          disposed = true
          if (parkTimer) clearTimeout(parkTimer)
          parkTimer = null
          if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
            window.removeEventListener('pointerdown', gesture, { capture: true })
            window.removeEventListener('keydown', gesture, { capture: true })
          }
          if (audio) {
            try { void audio.close?.().catch?.(() => {}) } catch {}
            audio = null
          }
        },
      }
    }

    function startNotifySound(ctx, config) {
      let statusStore
      try {
        statusStore = ctx.uiSession?.sessionStatus ?? ctx.get?.('uiSession:sessionStatus')
      } catch {
        statusStore = undefined
      }
      if (!statusStore || typeof statusStore.subscribe !== 'function' || typeof statusStore.getSnapshot !== 'function') {
        console.warn(`[${PLUGIN_ID}] uiSession:sessionStatus is unavailable; scenario sounds are disabled.`)
        return () => {}
      }
      const player = createSoundPlayer(() => readRef(config?.notifyVolume, SOUND_VOLUME_RANGE.default))
      let state = null
      let active = true
      const filteredSnapshot = () => {
        let rows
        try { rows = ctx.sessions?.list?.getSnapshot()?.byId } catch { rows = undefined }
        const result = new Map()
        for (const [sessionId, status] of statusEntries(statusStore.getSnapshot())) {
          if (rows?.[sessionId]?.origin === 'subagent') continue
          result.set(sessionId, status)
        }
        return result
      }
      const onStatus = () => {
        if (!active) return
        const result = computeSoundTransitions(state, filteredSnapshot())
        state = result.state
        for (const event of result.events) {
          const field = SOUND_FIELDS[event.kind]
          const fallback = SOUND_DEFAULTS[field]
          const configured = readRef(config?.[field], fallback)
          const choice = SOUND_OPTIONS.includes(configured) ? configured : 'off'
          if (choice !== 'off') player.play(choice)
        }
      }
      let unsubscribe
      try {
        unsubscribe = statusStore.subscribe(onStatus)
      } catch {
        player.dispose()
        return () => {}
      }
      onStatus()
      return () => {
        active = false
        try { unsubscribe?.() } catch {}
        player.dispose()
      }
    }

    const AUTO_WIDTH_SELECTOR = "[data-conversation-content][data-conversation-variant='main']"
    const AUTO_WIDTH_HOST_VARS = ['--dsh-conversation-column-width', '--dsh-conversation-viewport-width']
    const AUTO_WIDTH_SIDE_GUTTER_PX = 80
    const AUTO_WIDTH_RESERVE_PX = AUTO_WIDTH_SIDE_GUTTER_PX * 2
    const AUTO_WIDTH_PANEL_EXTRA_PX = AUTO_WIDTH_SIDE_GUTTER_PX - 32
    const AUTO_WIDTH_PROBE_ATTEMPTS = 3
    const AUTO_WIDTH_STYLE_ATTR = `${PLUGIN_ID}-auto-width`

    function autoWidthCss() {
      return String.raw`
        [data-conversation-content][data-conversation-variant='main'] {
          --dsh-chat-content-width-resolved: max(
            640px,
            min(
              calc(var(--dsh-conversation-column-width, 0px) - ${AUTO_WIDTH_RESERVE_PX}px),
              calc(var(--dsh-conversation-viewport-width, 0px) - ${AUTO_WIDTH_RESERVE_PX}px - var(--dsh-chat-end-reserve, 0px))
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
                - ${AUTO_WIDTH_PANEL_EXTRA_PX}px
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
    }

    function hostWidthAxisAvailable(element) {
      try {
        const computed = getComputedStyle(element)
        return AUTO_WIDTH_HOST_VARS.every((name) => {
          const value = computed.getPropertyValue(name).trim()
          return value !== '' && value !== '0px'
        })
      } catch {
        return false
      }
    }

    function startAutoWidth() {
      const style = document.createElement('style')
      style.dataset.plugin = AUTO_WIDTH_STYLE_ATTR
      style.textContent = autoWidthCss()
      document.head.append(style)
      let finished = false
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
        if (finished) return
        const element = document.querySelector(AUTO_WIDTH_SELECTOR)
        if (!element) return
        if (hostWidthAxisAvailable(element)) {
          finished = true
          stopMonitoring()
          return
        }
        if (attempts < AUTO_WIDTH_PROBE_ATTEMPTS) {
          attempts += 1
          schedule()
          return
        }
        finished = true
        stopMonitoring()
        style.remove()
        console.warn(`[${PLUGIN_ID}] DSH 的会话宽度变量（${AUTO_WIDTH_HOST_VARS.join('、')}）不可用，已停用自动最大宽度样式并保留宿主原布局。`)
      }
      const schedule = () => {
        if (finished || frame !== null) return
        frame = requestAnimationFrame(inspect)
      }
      observer = new MutationObserver(() => schedule())
      observer.observe(document.documentElement, { childList: true, subtree: true })
      schedule()
      return () => {
        finished = true
        stopMonitoring()
        style.remove()
      }
    }

    function startRestartTitlebar(getSessionId) {
      if (typeof window === 'undefined' || typeof document === 'undefined') return () => {}
      let disposed = false
      let button = null
      let menu = null
      let refreshItem = null
      let restartItem = null
      let attempts = 0
      let retryTimer = null
      let probeTimer = null
      let revertTimer = null
      let phase = 'idle'
      const controller = new AbortController()

      const clearRevert = () => {
        if (revertTimer) clearTimeout(revertTimer)
        revertTimer = null
      }
      const reset = () => {
        clearRevert()
        phase = 'idle'
        if (button) {
          button.disabled = false
          button.removeAttribute('aria-busy')
        }
        if (restartItem) {
          restartItem.textContent = '重启 DSH'
          restartItem.disabled = false
          restartItem.setAttribute('title', '重启 DeepSeek Harness 应用与 Host')
          restartItem.removeAttribute('aria-busy')
        }
      }
      const fail = (message) => {
        phase = 'failed'
        if (button) {
          button.disabled = false
          button.removeAttribute('aria-busy')
          button.setAttribute('aria-label', message || '重启失败')
        }
        if (restartItem) {
          restartItem.textContent = '重启失败'
          restartItem.disabled = false
          restartItem.setAttribute('title', message || '重启失败')
        }
        clearRevert()
        revertTimer = setTimeout(reset, 2500)
      }
      const onOutside = (event) => {
        if (menu && !menu.contains(event.target) && button && !button.contains(event.target)) closeMenu()
      }
      const onKey = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          closeMenu()
        }
      }
      const closeMenu = () => {
        if (menu) {
          try { menu.remove() } catch {}
          menu = null
        }
        refreshItem = null
        restartItem = null
        if (button) button.setAttribute('aria-expanded', 'false')
        document.removeEventListener('pointerdown', onOutside, true)
        document.removeEventListener('keydown', onKey, true)
      }
      const send = async () => {
        clearRevert()
        phase = 'busy'
        if (button) {
          button.disabled = true
          button.setAttribute('aria-busy', 'true')
        }
        if (restartItem) {
          restartItem.disabled = true
          restartItem.setAttribute('aria-busy', 'true')
          restartItem.textContent = '正在重启…'
        }
        try {
          const response = await fetch(RESTART_URL, { method: 'POST', credentials: 'same-origin', signal: controller.signal })
          if (response.status === 202) return
          let message = `重启被拒绝（HTTP ${response.status}）`
          try {
            const body = await response.json()
            if (body?.reason) message = restartFailureText(body)
          } catch {}
          if (!disposed) fail(message)
        } catch {
          if (!disposed) fail('重启请求未送达，请稍后重试')
        }
      }
      const menuItem = (label, title, onActivate) => {
        const item = document.createElement('button')
        item.type = 'button'
        item.setAttribute('role', 'menuitem')
        item.textContent = label
        if (title) item.setAttribute('title', title)
        item.setAttribute('style', `display:block;width:100%;text-align:left;padding:8px 12px;border:0;border-radius:6px;background:transparent;color:${UI.text};font:inherit;font-size:13px;cursor:pointer;`)
        item.addEventListener('click', (event) => {
          event.preventDefault()
          event.stopPropagation()
          onActivate(item)
        })
        return item
      }
      const openMenu = () => {
        if (disposed || menu || !button) return
        const anchor = button.getBoundingClientRect()
        menu = document.createElement('div')
        menu.setAttribute('role', 'menu')
        menu.setAttribute('data-dsh-combo-kit-restart-menu', '')
        menu.setAttribute('style', [
          'position:fixed',
          `left:${Math.max(8, Math.min(anchor.left, window.innerWidth - 188))}px`,
          `top:${Math.min(anchor.bottom + 6, window.innerHeight - 120)}px`,
          'z-index:10002',
          'min-width:168px',
          'padding:6px',
          `border:1px solid ${UI.border}`,
          'border-radius:10px',
          `background:${UI.surface}`,
          `color:${UI.text}`,
          `box-shadow:${UI.elevation}`,
          'font-family:inherit',
        ].join(';'))
        refreshItem = menuItem('刷新页面', '重新加载当前页面，不中断后台任务', () => {
          closeMenu()
          const sessionId = typeof getSessionId === 'function' ? getSessionId() : null
          writeRefreshMarker(sessionId)
          setTimeout(() => {
            try { location.reload() } catch (error) { console.error(`[${PLUGIN_ID}] refresh failed:`, error) }
          }, REFRESH_DELAY_MS)
        })
        restartItem = menuItem('重启 DSH', '重启 DeepSeek Harness 应用与 Host', (item) => {
          if (disposed || phase === 'busy') return
          if (phase === 'failed') reset()
          if (phase === 'confirm') {
            void send()
            return
          }
          phase = 'confirm'
          item.textContent = '确认重启'
          item.setAttribute('title', '再次点击确认重启 DSH')
          clearRevert()
          revertTimer = setTimeout(reset, 4000)
        })
        menu.appendChild(refreshItem)
        menu.appendChild(restartItem)
        document.body.appendChild(menu)
        button.setAttribute('aria-expanded', 'true')
        document.addEventListener('pointerdown', onOutside, true)
        document.addEventListener('keydown', onKey, true)
      }
      const onClick = (event) => {
        event.preventDefault()
        event.stopPropagation()
        if (disposed || phase === 'busy') return
        if (menu) closeMenu()
        else openMenu()
      }
      const appendButton = (bar) => {
        if (disposed || button) return
        const existing = bar.querySelector(`[${TITLEBAR_ATTR}]`)
        if (existing) {
          button = existing
          return
        }
        button = document.createElement('button')
        button.type = 'button'
        button.setAttribute('role', 'menuitem')
        button.setAttribute('aria-haspopup', 'menu')
        button.setAttribute('aria-expanded', 'false')
        button.setAttribute(TITLEBAR_ATTR, '')
        button.textContent = '重启'
        button.addEventListener('pointerdown', (event) => event.preventDefault())
        button.addEventListener('mousedown', (event) => event.preventDefault())
        button.addEventListener('click', onClick)
        bar.appendChild(button)
      }
      const tryMount = () => {
        if (disposed || button) return
        let bar = null
        try {
          bar = document.querySelector('[data-windows-menu]')?.shadowRoot?.querySelector('[role="menubar"]') ?? null
        } catch {}
        if (bar) {
          appendButton(bar)
          return
        }
        if (attempts < 5) {
          attempts += 1
          retryTimer = setTimeout(tryMount, [80, 200, 500, 1000, 1800][attempts - 1])
        }
      }
      const onLoad = () => tryMount()
      window.addEventListener('load', onLoad, { once: true })
      const probe = async (attempt = 0) => {
        if (disposed) return
        try {
          const response = await fetch(RESTART_ENV_URL, { credentials: 'same-origin', signal: controller.signal })
          if (disposed) return
          if (!response.ok) {
            if (response.status === 404 && attempt < 8) {
              probeTimer = setTimeout(() => { probeTimer = null; void probe(attempt + 1) }, 250)
            }
            return
          }
          const env = await response.json()
          if (disposed) return
          if (env?.supported !== true && !(env?.environment === 'desktop' && env?.platform === 'win32')) return
          tryMount()
        } catch {
          if (!disposed && attempt < 8) {
            probeTimer = setTimeout(() => { probeTimer = null; void probe(attempt + 1) }, 250)
          }
        }
      }
      void probe()
      return () => {
        disposed = true
        closeMenu()
        clearRevert()
        if (retryTimer) clearTimeout(retryTimer)
        if (probeTimer) clearTimeout(probeTimer)
        retryTimer = null
        probeTimer = null
        try { controller.abort() } catch {}
        window.removeEventListener('load', onLoad)
        if (button) {
          button.removeEventListener('click', onClick)
          try { button.remove() } catch {}
          button = null
        }
        phase = 'idle'
      }
    }

    function restartFailureText(body) {
      if (body?.reason === 'busy') return '还有任务在运行，请结束后再重启'
      if (body?.reason === 'installing') return '插件正在安装或卸载，请稍后再试'
      if (body?.reason === 'cooldown') return '刚刚发起过重启，请稍后再试'
      if (body?.reason === 'unauthorized' || body?.reason === 'forbidden' || body?.reason === 'rejected') return '平台鉴权未通过，无法重启'
      if (body?.reason === 'disabled') return '重启功能已禁用'
      if (body?.reason === 'unsupported-platform') return '当前平台不支持重启'
      if (body?.reason === 'non-desktop') return '当前不是桌面应用环境'
      if (body?.reason === 'exe-not-found') return '找不到 DSH 程序路径，无法重启'
      return '重启失败，请稍后重试'
    }

    function readRefreshMarker() {
      if (typeof localStorage === 'undefined') return null
      try {
        const raw = localStorage.getItem(REFRESH_MARKER_KEY)
        if (raw === null) return null
        const marker = JSON.parse(raw)
        if (!marker || typeof marker.sessionId !== 'string' || !marker.sessionId || typeof marker.at !== 'number'
          || Date.now() - marker.at > REFRESH_MARKER_TTL_MS) {
          localStorage.removeItem(REFRESH_MARKER_KEY)
          return null
        }
        return marker
      } catch {
        return null
      }
    }

    function writeRefreshMarker(sessionId) {
      if (typeof localStorage === 'undefined' || typeof sessionId !== 'string' || !sessionId) return
      try {
        localStorage.setItem(REFRESH_MARKER_KEY, JSON.stringify({ sessionId, at: Date.now() }))
      } catch (error) {
        console.warn(`[${PLUGIN_ID}] could not remember the session across refresh:`, error)
      }
    }

    function clearRefreshMarker() {
      if (typeof localStorage === 'undefined') return
      try { localStorage.removeItem(REFRESH_MARKER_KEY) } catch {}
    }

    /** Restore the open Session after a same-origin page refresh without touching the Host. */
    function restorePendingRefresh(ctx) {
      let cancelled = false
      let timer = null
      const MAX_ROUNDS = 20
      const round = (index) => {
        if (cancelled) return
        const marker = readRefreshMarker()
        if (!marker) return
        const workspace = ctx.get?.('uiWorkspace')
        let accepted = false
        if (workspace && typeof workspace.openSession === 'function') {
          try {
            workspace.openSession(marker.sessionId)
            accepted = true
          } catch {}
        }
        if (accepted) {
          clearRefreshMarker()
          return
        }
        if (index < MAX_ROUNDS) timer = setTimeout(() => { timer = null; round(index + 1) }, 700)
      }
      timer = setTimeout(() => { timer = null; round(0) }, 1200)
      return () => {
        cancelled = true
        if (timer) clearTimeout(timer)
        timer = null
      }
    }

    const UI = {
      text: 'var(--dsw-alias-label-primary, inherit)',
      muted: 'var(--dsw-alias-label-secondary, rgba(128,128,128,0.9))',
      border: 'var(--dsw-alias-border-l3, rgba(128,128,128,0.18))',
      accent: 'var(--dsw-alias-state-business-primary, #4b8bbe)',
      danger: 'var(--dsw-alias-state-error-primary, #d93025)',
      surface: 'var(--dsw-alias-bg-layer-2, #fff)',
      elevation: 'var(--dsw-elevation-prominent, 0 8px 28px rgba(0,0,0,0.18))',
      primaryFill: 'var(--dsw-alias-button-primary-fill, #141619)',
      primaryText: 'var(--dsw-alias-label-primary-foreground, #fff)',
    }
    const HR_STYLE = { border: 0, borderTop: `1px solid ${UI.border}`, margin: '18px 0' }
    const SELECT_STYLE = {
      padding: '4px 8px',
      height: 28,
      lineHeight: '18px',
      boxSizing: 'border-box',
      borderRadius: 6,
      border: `1px solid ${UI.border}`,
      background: 'transparent',
      color: UI.text,
      fontSize: 12,
      cursor: 'pointer',
    }
    const SMALL_BUTTON_STYLE = {
      padding: '4px 10px',
      height: 28,
      lineHeight: '18px',
      boxSizing: 'border-box',
      whiteSpace: 'nowrap',
      borderRadius: 6,
      border: `1px solid ${UI.border}`,
      background: 'transparent',
      color: UI.text,
      fontSize: 12,
      cursor: 'pointer',
    }
    const BLUE_BUTTON_STYLE = {
      ...SMALL_BUTTON_STYLE,
      borderColor: UI.accent,
      background: UI.accent,
      color: '#fff',
    }

    const SESSION_DELETE_API = '/api/dsh-session-delete-api'
    const ATTACHMENT_HEADER = 'x-dsh-session-delete-attachments'
    const ATTACHMENT_SCOPE = 'images-files-cache'
    const TRASH_PANEL_ID = `${PLUGIN_ID}.trash`
    const CATALOG_PANEL_ID = `${PLUGIN_ID}.catalog`
    const CATALOG_DEFAULT_REGION = 'global'
    const CATALOG_REGION_LABELS = { global: '全球', china: '中国大陆' }
    const CATALOG_API_BASE = (() => {
      try {
        return new URL('dsh-combo-kit/api/catalog', new URL('.', document.baseURI)).pathname
      } catch {
        return '/dsh-combo-kit/api/catalog'
      }
    })()

    async function catalogApi(path, method = 'GET', body) {
      const response = await fetch(`${CATALOG_API_BASE}${path}`, {
        method,
        credentials: 'same-origin',
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      let data = null
      try { data = await response.json() } catch {}
      if (!response.ok || data?.ok === false) throw new Error(data?.error || `HTTP ${response.status}`)
      return data
    }

    function catalogDescription(description) {
      if (typeof description === 'string') return description
      if (!description || typeof description !== 'object') return ''
      return String(description.zh || description.en || '')
    }

    function catalogCount(value) {
      const number = Number(value || 0)
      if (number >= 10000) return `${(number / 10000).toFixed(1)}万`
      if (number >= 1000) return `${(number / 1000).toFixed(1)}k`
      return String(number)
    }

    function formatLog(entry) {
      if (!entry) return ''
      const date = new Date(entry.at)
      const pad = value => String(value).padStart(2, '0')
      return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())} ${entry.text}`
    }

    const UPDATE_STATE_KEY = `${PLUGIN_ID}:update-state`

    function readUpdateState() {
      try {
        const raw = localStorage.getItem(UPDATE_STATE_KEY)
        if (!raw) return {}
        const parsed = JSON.parse(raw)
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
      } catch {
        return {}
      }
    }

    function writeUpdateState(items) {
      try {
        const state = {}
        for (const item of items) {
          state[item.name] = { latest: item.latest, publishedAt: item.publishedAt || null }
        }
        localStorage.setItem(UPDATE_STATE_KEY, JSON.stringify(state))
      } catch {}
    }

    function isOfficialBundle(row) {
      return row?.official === true
        || row?.availability === 'installation'
        || String(row?.name ?? '').startsWith('@deepseek-ai/')
    }

    function homepageFromSource(source, name) {
      const text = String(source || '').trim()
      const gh = /^github:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/u.exec(text)
      if (gh) return `https://github.com/${gh[1]}`
      if (/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/iu.test(String(name || ''))) {
        return `https://www.npmjs.com/package/${name}`
      }
      return ''
    }

    function compareVersions(a, b) {
      const parse = value => {
        const raw = String(value || '').replace(/^v/u, '')
        const [core, pre] = raw.split(/[-+]/u)
        return { nums: core.split('.').map(part => Number(part) || 0), pre: pre || '' }
      }
      const x = parse(a), y = parse(b)
      for (let i = 0; i < 3; i++) {
        if (x.nums[i] !== y.nums[i]) return x.nums[i] - y.nums[i]
      }
      if (x.pre === y.pre) return 0
      if (!x.pre) return 1
      if (!y.pre) return -1
      return x.pre.localeCompare(y.pre, undefined, { numeric: true, sensitivity: 'base' })
    }

    function versionSatisfies(version, range) {
      const text = String(range || '').trim()
      if (!text || text === '*') return true
      return text.split(/\s*\|\|\s*/u).some(part =>
        part.trim().split(/\s+/u).filter(Boolean).every(token => {
          const match = /^(>=|<=|>|<|\^|~|=)?(.+)$/u.exec(token)
          if (!match) return false
          const op = match[1] || '='
          const base = match[2]
          const diff = compareVersions(version, base)
          if (op === '>=') return diff >= 0
          if (op === '<=') return diff <= 0
          if (op === '>') return diff > 0
          if (op === '<') return diff < 0
          if (op === '^') {
            if (diff < 0) return false
            const major = Number(String(base).replace(/^v/u, '').split('.')[0]) || 0
            return major === 0 ? true : Number(String(version).split('.')[0]) === major
          }
          if (op === '~') {
            if (diff < 0) return false
            const seg = String(base).replace(/^v/u, '').split('.')
            return seg.length < 2 || Number(String(version).split('.')[1]) === Number(seg[1])
          }
          return diff === 0
        }))
    }

    async function npmPackageInfo(name) {
      const empty = { date: '', version: '', requirement: '', incompatible: false }
      const text = String(name || '')
      if (!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/iu.test(text)) return empty
      const encoded = text.startsWith('@') ? `@${encodeURIComponent(text.slice(1))}` : encodeURIComponent(text)
      const controller = typeof AbortController === 'function' ? new AbortController() : null
      const timer = controller ? setTimeout(() => controller.abort(), 8000) : null
      try {
        const res = await fetch(`https://registry.npmjs.org/${encoded}`, { signal: controller?.signal })
        if (!res.ok) return empty
        const data = await res.json()
        const latest = data?.['dist-tags']?.latest
        const info = latest && data?.versions?.[latest] ? data.versions[latest] : null
        const date = latest && typeof data?.time?.[latest] === 'string' ? data.time[latest].slice(0, 10) : ''
        const version = typeof latest === 'string' ? latest : ''
        const ranges = []
        if (typeof info?.engines?.dsh === 'string') ranges.push(info.engines.dsh)
        for (const range of ranges) {
          if (!versionSatisfies('0.4.0-rc.1', range)) return { date, version, requirement: range, incompatible: true }
        }
        return { date, version, requirement: '', incompatible: false }
      } catch {
        return empty
      } finally {
        if (timer) clearTimeout(timer)
      }
    }

    function sessionDeletePath(path) {
      try {
        const dir = new URL('.', document.baseURI).pathname
        const mount = dir === '/' ? '' : dir.replace(/\/$/, '')
        return `${mount}${SESSION_DELETE_API}${path}`
      } catch {
        return `${SESSION_DELETE_API}${path}`
      }
    }

    function sessionDeleteFailure(message, code, status) {
      return Object.assign(new Error(message || '会话删除操作失败'), { code, status })
    }

    async function sessionDeleteRequest(path, options = {}) {
      const method = options.method || 'GET'
      const headers = {}
      if (options.attachment) headers[ATTACHMENT_HEADER] = ATTACHMENT_SCOPE
      let body
      if (method !== 'GET') {
        headers['content-type'] = 'application/json'
        body = JSON.stringify(options.body ?? {})
      }
      let response
      const controller = typeof AbortController === 'function' ? new AbortController() : null
      const timer = controller ? setTimeout(() => controller.abort(), 12000) : null
      try {
        response = await fetch(sessionDeletePath(path), { method, headers, body, credentials: 'same-origin', ...controller ? { signal: controller.signal } : {} })
      } catch (error) {
        if (controller?.signal.aborted) throw sessionDeleteFailure('会话删除服务响应超时，请点刷新重试')
        throw sessionDeleteFailure(`会话删除服务不可用：${error instanceof Error ? error.message : '网络错误'}`)
      } finally {
        if (timer) clearTimeout(timer)
      }
      if (response.status === 401) throw sessionDeleteFailure('需要宿主的 Web 身份，请重新打开 DSH 页面', 'unauthenticated', 401)
      if (response.status === 403) throw sessionDeleteFailure('非受信来源或无权访问', 'untrusted-origin', 403)
      let payload
      try {
        payload = await response.json()
      } catch {
        payload = null
      }
      if (payload === null || typeof payload !== 'object') {
        throw sessionDeleteFailure(`会话删除服务不可用（HTTP ${response.status}）`, 'channel-not-envelope', response.status)
      }
      if (payload.ok !== true) {
        const failure = payload.error
        throw sessionDeleteFailure(failure?.message || `会话删除操作失败（HTTP ${response.status}）`, failure?.code, response.status)
      }
      return payload.value
    }

    async function applySessionDelete(action, ids, partial = false) {
      const value = await sessionDeleteRequest('/apply', {
        method: 'POST',
        body: { action, ids },
        attachment: action === 'purge',
      })
      if (!Array.isArray(value)) throw sessionDeleteFailure('会话删除服务返回格式异常')
      if (partial) return value
      const failure = value.find(outcome => outcome && outcome.ok === false)
      if (failure) {
        throw sessionDeleteFailure(failure.error?.message || '会话删除操作失败', failure.error?.code)
      }
      return value
    }

    function sessionDeleteError(error) {
      const code = error?.code
      if (code === 'sessiondelete/live') return '会话仍有活动（运行中的对话、后台作业、定时任务或关联子会话），请先停止后再移入回收站'
      if (code === 'sessiondelete/not-found') return '会话或回收站条目不存在，可能已经被处理'
      if (code === 'sessiondelete/trash-empty') return '回收站已经是空的'
      if (code === 'sessiondelete/project-missing') return '原项目不存在，恢复会放入未分组'
      if (error?.status === 404 || /HTTP 404/.test(error?.message || '')) return '会话删除服务当前不可用，请稍后再试'
      return error instanceof Error && error.message ? error.message : '操作失败'
    }

    function formatDeletedAt(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return ''
      try { return new Date(value).toLocaleString() } catch { return '' }
    }

    const BATCH_PICK_ATTR = 'data-dsh-combo-kit-batch-pick'
    const LEADING_SLOT = 'sidebar.session.row.leading'
    const ROW_ACTION_SLOT = 'sidebar.workspaces.session.row.action'
    const UNGROUPED_PROJECT_DIR = '__dsh-combo-kit-ungrouped'
    const BATCH_CSS_ATTR = `${PLUGIN_ID}-batch-pick`
    const EMPTY_ROW_BY_ID = Object.freeze({})

    function unescapeProjectKey(encoded) {
      return String(encoded || '').replace(/~([0-9A-F]{4})/g, (_whole, hex) => String.fromCharCode(parseInt(hex, 16)))
    }

    /** Decode the upstream project key (`--E--tmp--...--`, `~XXXX` escapes) into a folder label. */
    function projectLabel(projectDir) {
      const bare = unescapeProjectKey(String(projectDir || '').replace(/^--/, '').replace(/--$/, ''))
      return bare === '' || bare === '_no-cwd' ? '未记录项目' : bare
    }

    /** Group trash entries by their project folder, newest first within each group. */
    function groupTrashRows(rows, mode = 'folder') {
      if (!Array.isArray(rows) || rows.length === 0) return []
      const ordered = [...rows].sort((a, b) => (Number(b?.deletedAt) || 0) - (Number(a?.deletedAt) || 0))
      if (mode !== 'folder') {
        return [{ key: '__flat__', label: '', ungrouped: false, rows: ordered }]
      }
      const groups = new Map()
      for (const row of ordered) {
        const key = row?.workspaceMissing || !row?.projectDir ? UNGROUPED_PROJECT_DIR : row.projectDir
        const ungrouped = key === UNGROUPED_PROJECT_DIR
        const label = ungrouped ? '未分组' : projectLabel(key)
        if (!groups.has(key)) groups.set(key, { key, label, ungrouped, rows: [] })
        groups.get(key).rows.push(row)
      }
      return [...groups.values()].sort((a, b) => {
        if (a.ungrouped !== b.ungrouped) return a.ungrouped ? 1 : -1
        return a.label.localeCompare(b.label, 'zh-Hans-CN', { numeric: true })
      })
    }

    /** State for host-list multi-selection (normal click, Shift range, select all, partial failures). */
    function createBatchSelectionScene() {
      let state = { selecting: false, busy: false, picks: [], anchor: null }
      const listeners = new Set()
      const emit = () => { for (const listener of [...listeners]) { try { listener() } catch {} } }
      const set = (next) => { state = next; emit() }
      const same = (a, b) => a.selecting === b.selecting && a.busy === b.busy && a.anchor === b.anchor
        && a.picks.length === b.picks.length && a.picks.every((item, index) => item.sessionId === b.picks[index].sessionId)
      return {
        get: () => state,
        subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
        setBusy(busy) { if (state.busy !== Boolean(busy)) set({ ...state, busy: Boolean(busy) }) },
        enter(seed) {
          if (state.selecting && (seed === undefined || state.anchor === seed.sessionId)) return
          const picks = seed && !state.picks.some(item => item.sessionId === seed.sessionId)
            ? [...state.picks, { sessionId: seed.sessionId, title: seed.title }]
            : state.picks
          set({ ...state, selecting: true, picks, anchor: seed ? seed.sessionId : state.anchor })
        },
        exit() {
          const next = { selecting: false, busy: false, picks: [], anchor: null }
          if (!same(state, next)) set(next)
        },
        toggle(item, visible = []) {
          if (item.shift && Array.isArray(visible) && visible.length) {
            const anchorId = state.anchor || item.sessionId
            const from = visible.findIndex(entry => entry.sessionId === anchorId)
            const to = visible.findIndex(entry => entry.sessionId === item.sessionId)
            if (from >= 0 && to >= 0) {
              const start = Math.min(from, to)
              const end = Math.max(from, to)
              const range = visible.slice(start, end + 1)
              const rangeIds = new Set(range.map(entry => entry.sessionId))
              const anchorSelected = state.picks.some(entry => entry.sessionId === anchorId)
              const base = state.picks.filter(entry => !rangeIds.has(entry.sessionId))
              const picks = anchorSelected
                ? [...base, ...range.filter(entry => !base.some(pick => pick.sessionId === entry.sessionId))]
                : base
              set({ ...state, selecting: true, picks, anchor: anchorId })
              return
            }
          }
          const exists = state.picks.some(entry => entry.sessionId === item.sessionId)
          const picks = exists
            ? state.picks.filter(entry => entry.sessionId !== item.sessionId)
            : [...state.picks, { sessionId: item.sessionId, title: item.title || '' }]
          set({ ...state, selecting: true, picks, anchor: item.sessionId })
        },
        selectAll(items) {
          const byId = new Map(state.picks.map(item => [item.sessionId, item]))
          for (const item of items || []) {
            if (!byId.has(item.sessionId)) byId.set(item.sessionId, { sessionId: item.sessionId, title: item.title || '' })
          }
          set({ ...state, selecting: true, picks: [...byId.values()] })
        },
        clear() { set({ ...state, selecting: true, picks: [], anchor: null }) },
        removeSuccesses(ids) {
          const done = new Set(ids || [])
          set({ ...state, picks: state.picks.filter(item => !done.has(item.sessionId)) })
        },
        shrinkToFailures(ids) {
          const failed = new Set(ids || [])
          set({ ...state, picks: state.picks.filter(item => failed.has(item.sessionId)) })
        },
      }
    }

    function startSessionDelete(ctx) {
      const menus = ctx.contextMenus ?? ctx.get?.('contextMenus')
      const listeners = new Set()
      let notice = null
      let noticeTimer = null
      const emitNotice = () => {
        for (const listener of [...listeners]) {
          try { listener() } catch {}
        }
      }
      const subscribeNotice = (listener) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      }
      const getNotice = () => notice
      function clearNotice() {
        if (noticeTimer) clearTimeout(noticeTimer)
        noticeTimer = null
        if (notice !== null) {
          notice = null
          emitNotice()
        }
      }
      function showNotice(value) {
        if (noticeTimer) clearTimeout(noticeTimer)
        noticeTimer = null
        const current = { text: value.text, actionLabel: value.actionLabel, onAction: value.onAction }
        notice = current
        emitNotice()
        if (value.durationMs) {
          noticeTimer = setTimeout(() => {
            if (notice === current) {
              notice = null
              noticeTimer = null
              emitNotice()
            }
          }, value.durationMs)
        }
      }
      function undoEntries(entries, failedCount = 0) {
        if (!entries.length) return
        const ids = entries.map(entry => entry.id)
        const name = entries.length === 1 ? entries[0].title : `${entries.length} 条会话`
        const prefix = failedCount > 0 ? `已移入 ${entries.length} 条，${failedCount} 条失败：` : '已移入回收站：'
        showNotice({
          text: `${prefix}${name}`,
          actionLabel: '撤销',
          durationMs: 6000,
          onAction: async () => {
            clearNotice()
            try {
              await applySessionDelete('restore', ids)
              showNotice({ text: '已恢复', durationMs: 2200 })
            } catch (error) {
              console.warn(`[${PLUGIN_ID}] undo restore failed:`, error)
              showNotice({ text: sessionDeleteError(error), durationMs: 5000 })
            }
          },
        })
      }

      const scene = createBatchSelectionScene()
      const useSelection = () => useSyncExternalStore(scene.subscribe, scene.get, scene.get)
      const rowRegistry = new Map()
      const registerRow = (sessionId, info) => {
        const current = rowRegistry.get(sessionId)
        if (current) {
          current.title = info.title
          current.live = info.live
          current.owners += 1
        } else {
          rowRegistry.set(sessionId, { title: info.title, live: info.live, owners: 1 })
        }
      }
      const updateRow = (sessionId, info) => {
        const current = rowRegistry.get(sessionId)
        if (current) {
          current.title = info.title
          current.live = info.live
        }
      }
      const unregisterRow = (sessionId) => {
        const current = rowRegistry.get(sessionId)
        if (!current) return
        current.owners -= 1
        if (current.owners <= 0) rowRegistry.delete(sessionId)
      }
      const visiblePickItems = () => [...rowRegistry.entries()]
        .filter(([, info]) => !info.live)
        .map(([sessionId, info]) => ({ sessionId, title: info.title }))
      const pickableRow = (sessionId) => {
        const info = rowRegistry.get(sessionId)
        return info && !info.live ? { sessionId, title: info.title } : undefined
      }

      async function deletePicks(picks) {
        const items = Array.isArray(picks) ? picks.filter(item => item && item.sessionId) : []
        if (!items.length || scene.get().busy) return
        const ids = items.map(item => item.sessionId)
        scene.setBusy(true)
        try {
          const outcomes = await applySessionDelete('delete', ids, true)
          const entries = []
          const failed = []
          outcomes.forEach((outcome, index) => {
            if (outcome && outcome.ok === false) {
              failed.push({ id: ids[index], title: items[index].title || '会话', error: outcome.error })
              return
            }
            const value = outcome?.value
            if (value && (value.id || value.entryId)) {
              entries.push({ id: value.id ?? value.entryId, title: value.title || items[index].title || '会话' })
            }
          })
          if (failed.length) scene.shrinkToFailures(failed.map(item => item.id))
          else scene.removeSuccesses(ids)
          if (failed.length) {
            const first = failed[0]
            const reason = sessionDeleteError({ code: first.error?.code, message: first.error?.message })
            const prefix = failed.length === 1 ? `「${first.title}」无法移入回收站：` : `${failed.length} 条会话无法移入回收站：`
            showNotice({ text: `${prefix}${reason}`, durationMs: 6000 })
          }
          if (entries.length) undoEntries(entries, failed.length)
        } catch (error) {
          console.warn(`[${PLUGIN_ID}] move to trash failed:`, error)
          showNotice({ text: sessionDeleteError(error), durationMs: 5000 })
        } finally {
          scene.setBusy(false)
        }
      }

      function NoticeOverlay() {
        const current = useSyncExternalStore(subscribeNotice, getNotice, getNotice)
        const [busy, setBusy] = useState(false)
        if (!current) return null
        const runAction = async () => {
          if (busy || typeof current.onAction !== 'function') return
          setBusy(true)
          try { await current.onAction() } catch (error) {
            showNotice({ text: sessionDeleteError(error), durationMs: 5000 })
          } finally {
            setBusy(false)
          }
        }
        return h('div', {
          role: 'status',
          style: {
            position: 'fixed',
            left: '50%',
            bottom: 24,
            transform: 'translateX(-50%)',
            zIndex: 10000,
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            padding: '10px 14px',
            borderRadius: 8,
            border: `1px solid ${UI.border}`,
            background: UI.surface,
            color: UI.text,
            boxShadow: UI.elevation,
            fontSize: 13,
            maxWidth: '80vw',
          },
        },
        h('span', null, current.text),
        current.actionLabel && h('button', {
          type: 'button',
          disabled: busy,
          onClick: () => { void runAction() },
          style: {
            padding: '4px 10px',
            border: `1px solid ${UI.primaryFill}`,
            borderRadius: 6,
            background: UI.primaryFill,
            color: UI.primaryText,
            fontSize: 12,
            cursor: busy ? 'wait' : 'pointer',
          },
        }, current.actionLabel))
      }

      function BatchPick({ sessionId, displayTitle, seat }) {
        const store = ctx.sessions?.list
        const subscribeRows = (listener) => {
          if (store && typeof store.subscribe === 'function') {
            const dispose = store.subscribe(listener)
            return typeof dispose === 'function' ? dispose : () => {}
          }
          return () => {}
        }
        const getRows = () => {
          try { return store?.getSnapshot?.()?.byId ?? EMPTY_ROW_BY_ID } catch { return EMPTY_ROW_BY_ID }
        }
        const byId = useSyncExternalStore(subscribeRows, getRows, getRows)
        const row = byId?.[sessionId] || {}
        const title = String(row.title || '').trim() || displayTitle || '会话'
        const live = row.running === true
        useEffect(() => {
          registerRow(sessionId, { title, live })
          return () => { unregisterRow(sessionId) }
        }, [sessionId])
        useEffect(() => {
          updateRow(sessionId, { title, live })
        }, [sessionId, title, live])
        const selection = useSelection()
        const shiftRef = useRef(false)
        if (!selection.selecting) return null
        const checked = selection.picks.some(item => item.sessionId === sessionId)
        return h('span', {
          [BATCH_PICK_ATTR]: '',
          'data-seat': seat,
          style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 16, height: 16, flexShrink: 0 },
        },
        h('input', {
          type: 'checkbox',
          checked,
          disabled: live || selection.busy,
          'aria-label': `选择会话 ${title}`,
          title: live ? '会话正在运行，不能选择' : title,
          onMouseDown: event => { shiftRef.current = Boolean(event.shiftKey) },
          onClick: event => event.stopPropagation(),
          onChange: () => { scene.toggle({ sessionId, title, shift: shiftRef.current }, visiblePickItems()) },
          style: { margin: 0, cursor: live ? 'default' : 'pointer' },
        }))
      }

      function BatchBar() {
        const selection = useSelection()
        const [expanded, setExpanded] = useState(false)
        useEffect(() => {
          if (!selection.selecting) return
          const interactive = `button,a,input,select,textarea,[role="button"],[role="menuitem"],[role="menu"],[${BATCH_PICK_ATTR}]`
          const registeredRowTarget = (event) => {
            const target = event.target
            if (!target || typeof target.closest !== 'function') return null
            const row = target.closest('[data-row-key^="session:"]')
            if (!row) return null
            const key = row.getAttribute?.('data-row-key') || ''
            if (!key.startsWith('session:')) return null
            const sessionId = key.slice(8)
            if (!sessionId || !rowRegistry.has(sessionId)) return null
            if (target.closest(interactive)) return null
            return sessionId
          }
          const handleMouseDown = (event) => {
            if (!event.shiftKey) return
            if (registeredRowTarget(event) === null) return
            event.preventDefault()
          }
          const handleClick = (event) => {
            const sessionId = registeredRowTarget(event)
            if (sessionId === null) return
            event.preventDefault()
            event.stopPropagation()
            if (event.type === 'dblclick' || (event.type === 'click' && event.detail > 1)) return
            const item = pickableRow(sessionId)
            if (!item) return
            scene.toggle({ ...item, shift: Boolean(event.shiftKey) }, visiblePickItems())
          }
          const isEditable = (target) => target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName || ''))
          const handleKey = (event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              scene.exit()
              return
            }
            if (isEditable(event.target)) return
            if ((event.ctrlKey || event.metaKey) && (event.key === 'a' || event.key === 'A')) {
              event.preventDefault()
              scene.selectAll(visiblePickItems())
              return
            }
            if ((event.key === 'Delete' || event.key === 'Backspace') && scene.get().picks.length) {
              event.preventDefault()
              void deletePicks(scene.get().picks)
            }
          }
          document.addEventListener('mousedown', handleMouseDown, true)
          document.addEventListener('click', handleClick, true)
          document.addEventListener('dblclick', handleClick, true)
          document.addEventListener('keydown', handleKey, true)
          return () => {
            document.removeEventListener('mousedown', handleMouseDown, true)
            document.removeEventListener('click', handleClick, true)
            document.removeEventListener('dblclick', handleClick, true)
            document.removeEventListener('keydown', handleKey, true)
          }
        }, [selection.selecting])
        if (!selection.selecting) return null
        const count = selection.picks.length
        const button = (label, onClick, disabled, primary, title) => h('button', {
          type: 'button',
          disabled: Boolean(disabled),
          title,
          onClick,
          style: {
            ...SMALL_BUTTON_STYLE,
            background: primary ? UI.primaryFill : 'transparent',
            color: primary ? UI.primaryText : UI.text,
            border: `1px solid ${primary ? UI.primaryFill : UI.border}`,
            opacity: disabled ? 0.4 : 1,
            cursor: disabled ? 'default' : 'pointer',
          },
        }, label)
        return h('div', {
          role: 'status',
          style: {
            position: 'fixed',
            left: '50%',
            bottom: 88,
            transform: 'translateX(-50%)',
            zIndex: 10001,
            padding: '8px 12px',
            borderRadius: 12,
            border: `1px solid ${UI.border}`,
            background: UI.surface,
            color: UI.text,
            boxShadow: UI.elevation,
            fontSize: 12,
            maxWidth: '80vw',
          },
        },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          button('×', () => scene.exit(), false, false, '退出多选'),
          h('span', { style: { fontWeight: 600 } }, `已选 ${count} 条`),
          button(expanded ? '收起' : '展开', () => setExpanded(!expanded), false, false),
          button('全选可见', () => scene.selectAll(visiblePickItems()), selection.busy, false),
          count > 0 && button('取消全选', () => scene.clear(), selection.busy, false),
          button(`移入回收站${count ? ` ${count} 条` : ''}`, () => { void deletePicks(selection.picks) }, !count || selection.busy, true)),
        expanded && h('div', {
          style: { maxHeight: 160, overflowY: 'auto', marginTop: 8, borderTop: `1px solid ${UI.border}`, paddingTop: 6 },
        }, selection.picks.length === 0
          ? h('div', { style: { color: UI.muted } }, '尚未选择会话')
          : selection.picks.map(item => h('div', {
            key: item.sessionId,
            style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '3px 0' },
          },
          h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.title || '会话'),
          button('×', () => scene.toggle(item, visiblePickItems()), false, false, '移除')))))
      }

      function TrashPanelIcon() {
        return h('svg', {
          width: 18,
          height: 18,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        h('path', { d: 'M4 7h16' }),
        h('path', { d: 'M9 7V5h6v2' }),
        h('path', { d: 'M6.5 7l1 12h9l1-12' }),
        h('path', { d: 'M10 11v5M14 11v5' }))
      }

      function TrashPanel() {
        const [rows, setRows] = useState([])
        const [loading, setLoading] = useState(true)
        const [busy, setBusy] = useState(false)
        const [error, setError] = useState('')
        const [selected, setSelected] = useState([])
        const [sortMode, setSortMode] = useState('folder')
        const alive = useRef(true)
        const load = useCallback(async () => {
          setLoading(true)
          setError('')
          try {
            const value = await sessionDeleteRequest('/list')
            if (!alive.current) return
            const next = Array.isArray(value) ? value : []
            setRows(next)
            const available = new Set(next.map(row => row.id))
            setSelected(current => current.filter(id => available.has(id)))
          } catch (failure) {
            if (alive.current) setError(sessionDeleteError(failure))
          } finally {
            if (alive.current) setLoading(false)
          }
        }, [])
        useEffect(() => {
          alive.current = true
          void load()
          return () => { alive.current = false }
        }, [load])
        const runWrite = async (operation, clearSelection = false) => {
          if (busy) return
          setBusy(true)
          setError('')
          try {
            await operation()
            if (clearSelection && alive.current) setSelected([])
            if (alive.current) await load()
          } catch (failure) {
            console.warn(`[${PLUGIN_ID}] trash operation failed:`, failure)
            if (alive.current) setError(sessionDeleteError(failure))
          } finally {
            if (alive.current) setBusy(false)
          }
        }
        const titleOf = row => row.title || row.sessionId || row.id || '未命名会话'
        const toggleSelected = (id) => setSelected(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id])
        const toggleGroup = (ids) => setSelected(current => {
          const all = ids.every(id => current.includes(id))
          return all ? current.filter(id => !ids.includes(id)) : [...new Set([...current, ...ids])]
        })
        const restoreRows = (ids) => {
          if (!ids.length) return
          void runWrite(() => applySessionDelete('restore', ids), true)
        }
        const purgeRows = (ids) => {
          if (busy || !ids.length) return
          if (!window.confirm(ids.length === 1
            ? `彻底删除「${titleOf(rows.find(row => row.id === ids[0]) || {})}」？此操作不可恢复。`
            : `彻底删除选中的 ${ids.length} 条会话？此操作不可恢复。`)) return
          void runWrite(() => applySessionDelete('purge', ids), true)
        }
        const emptyTrash = () => {
          if (busy) return
          if (!window.confirm('清空回收站并彻底删除全部条目？此操作不可恢复。')) return
          void runWrite(() => sessionDeleteRequest('/empty', { method: 'POST', body: {}, attachment: true }), true)
        }
        const meta = (row) => {
          const parts = []
          if (row.subagentCount > 0) parts.push(`含 ${row.subagentCount} 个子会话`)
          if (row.wasArchived) parts.push('原为归档')
          const when = formatDeletedAt(row.deletedAt)
          if (when) parts.push(when)
          return parts.join(' · ')
        }
        const groups = groupTrashRows(rows, sortMode)
        const selectedSet = new Set(selected)
        return h('div', { style: { padding: '18px 20px', color: UI.text, fontSize: 13, maxWidth: 820 } },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 6 } },
            h('div', null,
              h('h2', { style: { margin: 0, fontSize: 18, fontWeight: 600 } }, '回收站'),
              h('div', { style: { color: UI.muted, fontSize: 12, marginTop: 4 } }, '移入回收站的会话可以在这里恢复，或彻底删除。')),
            h('div', { style: { display: 'flex', gap: 6 } },
              h('button', {
                type: 'button',
                style: SMALL_BUTTON_STYLE,
                disabled: loading || busy,
                onClick: () => setSortMode(mode => mode === 'folder' ? 'time-desc' : 'folder'),
              }, sortMode === 'folder' ? '按时间' : '按文件夹'),
              h('button', { type: 'button', style: SMALL_BUTTON_STYLE, disabled: loading || busy, onClick: () => { void load() } }, '刷新'))),
          error && h('div', { style: { color: UI.danger, fontSize: 12, margin: '8px 0' } }, error),
          loading
            ? h('div', { style: { color: UI.muted, padding: '18px 0' } }, '加载中…')
            : rows.length === 0
              ? h('div', { style: { color: UI.muted, padding: '18px 0' } }, '回收站是空的。')
              : h('div', null,
                h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, margin: '8px 0 4px' } },
                  h('label', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer' } },
                    h('input', {
                      type: 'checkbox',
                      checked: selected.length > 0 && selected.length === rows.length,
                      disabled: busy,
                      onChange: () => setSelected(selected.length === rows.length ? [] : rows.map(row => row.id)),
                    }),
                    selected.length === rows.length ? '取消全选' : '全选'),
                  selected.length > 0 && h('button', {
                    type: 'button',
                    style: SMALL_BUTTON_STYLE,
                    disabled: busy,
                    onClick: () => restoreRows(selected),
                  }, `恢复所选 ${selected.length}`),
                  selected.length > 0 && h('button', {
                    type: 'button',
                    style: { ...SMALL_BUTTON_STYLE, color: UI.danger },
                    disabled: busy,
                    onClick: () => purgeRows(selected),
                  }, `彻底删除所选 ${selected.length}`)),
                groups.map(group => h('div', { key: group.key, style: { marginTop: 8 } },
                  !group.flat && h('div', {
                    style: { display: 'flex', alignItems: 'center', gap: 8, padding: '6px 2px', borderTop: `1px solid ${UI.border}`, fontWeight: 600, fontSize: 12 },
                    title: group.key,
                  },
                  h('input', {
                    type: 'checkbox',
                    'aria-label': `勾选${group.label}`,
                    checked: group.rows.every(row => selectedSet.has(row.id)),
                    disabled: busy,
                    onChange: () => toggleGroup(group.rows.map(row => row.id)),
                  }),
                  h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, group.label),
                  h('span', { style: { color: UI.muted, fontWeight: 400 } }, `(${group.rows.length})`)),
                  group.rows.map(row => h('div', {
                    key: row.id,
                    style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14, padding: '8px 2px 8px 18px', borderTop: `1px solid ${UI.border}` },
                  },
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 } },
                    h('input', {
                      type: 'checkbox',
                      'aria-label': `选择回收站会话 ${titleOf(row)}`,
                      checked: selectedSet.has(row.id),
                      disabled: busy,
                      onChange: () => toggleSelected(row.id),
                    }),
                    h('div', { style: { minWidth: 0 } },
                      h('div', { style: { fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, titleOf(row)),
                      meta(row) && h('div', { style: { color: UI.muted, fontSize: 12, marginTop: 3 } }, meta(row)))),
                  h('div', { style: { display: 'flex', gap: 6, flexShrink: 0 } },
                    h('button', { type: 'button', style: SMALL_BUTTON_STYLE, disabled: busy, onClick: () => restoreRows([row.id]) }, '恢复'),
                    h('button', { type: 'button', style: { ...SMALL_BUTTON_STYLE, color: UI.danger }, disabled: busy, onClick: () => purgeRows([row.id]) }, '彻底删除')))))),
                h('div', { style: { borderTop: `1px solid ${UI.border}`, paddingTop: 10, marginTop: 8 } },
                  h('button', { type: 'button', style: { ...SMALL_BUTTON_STYLE, color: UI.danger }, disabled: busy, onClick: emptyTrash }, '清空回收站'))))
      }

      const disposers = []
      const addDisposer = (dispose) => { if (typeof dispose === 'function') disposers.push(dispose) }
      if (menus && typeof menus.register === 'function') {
        try {
          addDisposer(menus.register({
            id: `${PLUGIN_ID}.session-menu`,
            target: 'session',
            order: 700,
            observe: () => {
              try {
                const list = ctx.sessions?.list
                return list ? [list] : []
              } catch {
                return []
              }
            },
            resolve: (target) => {
              let live = false
              try { live = ctx.sessions?.list?.getSnapshot()?.byId?.[target.sessionId]?.running === true } catch {}
              const selecting = scene.get().selecting
              return [
                {
                  id: 'batch-select',
                  label: selecting ? '退出多选' : '多选',
                  afterContent: true,
                  separatorBefore: true,
                  run: () => {
                    if (selecting) {
                      scene.exit()
                      return
                    }
                    const picked = pickableRow(target.sessionId)
                    scene.enter(picked ? { sessionId: target.sessionId, title: picked.title || target.displayTitle || '会话' } : undefined)
                  },
                },
                {
                  id: 'delete',
                  label: '移入回收站',
                  disabled: live,
                  danger: true,
                  afterContent: true,
                  run: () => { void deletePicks([{ sessionId: target.sessionId, title: target.displayTitle || '会话' }]) },
                },
              ]
            },
          }))
        } catch (error) {
          console.warn(`[${PLUGIN_ID}] session menu registration failed:`, error)
        }
      } else {
        console.warn(`[${PLUGIN_ID}] contextMenus is unavailable; the session deletion menu item is disabled.`)
      }
      let style = null
      try {
        if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
          style = document.createElement('style')
          style.dataset.plugin = BATCH_CSS_ATTR
          style.textContent = `[data-row-key^="session:"]:has([${BATCH_PICK_ATTR}][data-seat="leading"]) [${BATCH_PICK_ATTR}][data-seat="action"]{display:none!important}`
          document.head.append(style)
        }
        addDisposer(ctx.slots.inject(LEADING_SLOT, () => ctx.slots.register({
          name: LEADING_SLOT,
          id: `${PLUGIN_ID}.batch-pick-leading`,
          order: 300,
        }, props => h(BatchPick, { ...props, seat: 'leading' }))))
        addDisposer(ctx.slots.inject(ROW_ACTION_SLOT, () => ctx.slots.register({
          name: ROW_ACTION_SLOT,
          id: `${PLUGIN_ID}.batch-pick`,
          order: 300,
        }, props => h(BatchPick, { ...props, seat: 'action' }))))
        addDisposer(ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: TRASH_PANEL_ID,
          order: 900,
          label: () => '回收站',
        }, TrashPanelIcon)))
        addDisposer(ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: TRASH_PANEL_ID,
        }, TrashPanel)))
        addDisposer(ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: `${PLUGIN_ID}.notice`,
        }, NoticeOverlay)))
        addDisposer(ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: `${PLUGIN_ID}.batch-bar`,
        }, BatchBar)))
      } catch (error) {
        console.warn(`[${PLUGIN_ID}] trash panel registration failed:`, error)
      }
      return () => {
        scene.exit()
        clearNotice()
        if (style) { try { style.remove() } catch {}; style = null }
        for (const dispose of disposers.reverse()) {
          try { dispose() } catch {}
        }
      }
    }

    const GIT_ZH = {
      title: 'Git仓库同步',
      warning: '请仅同步到私有仓库！公开仓库会暴露 settings.yaml、插件与会话中的隐私信息和密钥。',
      repoUrl: '私有仓库地址（HTTPS）',
      token: 'Git 令牌',
      tokenPlaceholder: '已配置，留空保持不变',
      everyPrefix: '每',
      everySuffix: '天自动同步',
      syncSettings: '同步 DSH 设置',
      syncPluginConfigs: '同步插件清单与配置',
      syncSessions: '同步会话',
      confirmPrivate: '我确认该仓库为私有',
      confirmPull: '确认覆盖本地？（已留快照）',
      confirmRestore: '确认恢复此快照？',
      save: '保存',
      unsaved: '未保存',
      test: '测试连接',
      push: '立即推送',
      pull: '覆盖本地',
      clearToken: '清除令牌',
      restore: '恢复',
      connected: '连接正常',
      saved: '已保存',
      privateNeeded: '无法校验仓库私有性，请确认后重试',
      last: '上次',
      snapshots: '快照',
      messages: '提示',
      inProgress: '进行中',
      none: '-',
    }
    const GIT_EN = {
      title: 'Git repository sync',
      warning: 'Use a private repository only. A public repository exposes settings, plugins, and session contents.',
      repoUrl: 'Private repository URL (HTTPS)',
      token: 'Git token',
      tokenPlaceholder: 'Configured, leave empty to keep',
      everyPrefix: 'Auto-sync every',
      everySuffix: 'days',
      syncSettings: 'Sync DSH settings',
      syncPluginConfigs: 'Sync plugin manifests and configs',
      syncSessions: 'Sync sessions',
      confirmPrivate: 'I confirm this repository is private',
      confirmPull: 'Overwrite local? (snapshot saved)',
      confirmRestore: 'Restore this snapshot?',
      save: 'Save',
      unsaved: 'Unsaved',
      test: 'Test connection',
      push: 'Push now',
      pull: 'Overwrite local',
      clearToken: 'Clear token',
      restore: 'Restore',
      connected: 'Connected',
      saved: 'Saved',
      privateNeeded: 'Private status unavailable; confirm and retry',
      last: 'Last',
      snapshots: 'Snapshots',
      messages: 'Status',
      inProgress: 'In progress',
      none: '-',
    }
    const GIT_API = '/dsh-git-sync/api'
    const GIT_API_RETRY_MS = [150, 350, 700]

    async function gitApi(path, method, body) {
      const options = { method, credentials: 'same-origin' }
      if (body !== undefined) {
        options.headers = { 'content-type': 'application/json' }
        options.body = JSON.stringify(body)
      }
      for (let attempt = 0; ; attempt += 1) {
        const response = await fetch(`${GIT_API}/${path}`, options)
        if (method === 'GET' && response.status === 404 && attempt < GIT_API_RETRY_MS.length) {
          await new Promise(resolve => setTimeout(resolve, GIT_API_RETRY_MS[attempt]))
          continue
        }
        const data = await response.json().catch(() => ({ ok: false, error: `HTTP ${response.status}` }))
        if (!response.ok || data.ok === false) {
          throw Object.assign(new Error(data.error || `HTTP ${response.status}`), { code: data.code })
        }
        return data
      }
    }

    function gitFormatSize(stat) {
      if (!stat || !stat.files) return '0 项'
      const kb = Math.round(stat.bytes / 1024)
      const size = kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb} KB`
      return `${stat.files} 项 · ${size}`
    }

    /** Reused Git sync settings, embedded beneath the unified page's Git section. */
    function GitSettingsSection({ t }) {
      const [status, setStatus] = useState(null)
      const [form, setForm] = useState(null)
      const [token, setToken] = useState('')
      const [confirmPrivate, setConfirmPrivate] = useState(false)
      const [confirmPull, setConfirmPull] = useState(false)
      const [restoreName, setRestoreName] = useState('')
      const [busy, setBusy] = useState(false)
      const [progress, setProgress] = useState(null)
      const [notice, setNotice] = useState('')
      const [error, setError] = useState('')

      const refresh = useCallback(async () => {
        try {
          const data = await gitApi('status', 'GET')
          setStatus(data)
          setForm(current => current || { ...data.config })
          setError('')
        } catch (failure) {
          setError(failure.message)
        }
      }, [])

      useEffect(() => { void refresh() }, [refresh])

      const setField = (key, value) => setForm(current => ({ ...current, [key]: value }))
      const act = async (operation) => {
        if (busy) return
        setBusy(true)
        setError('')
        setNotice('')
        const timer = setInterval(() => {
          gitApi('progress', 'GET').then(value => setProgress(value?.active ? value : null)).catch(() => {})
        }, 400)
        try {
          const result = await operation()
          if (result === 'saved') setNotice(t('saved'))
          else if (result === 'connected') setNotice(t('connected'))
          else if (result && typeof result.files === 'number') {
            setNotice(`${result.changed ? (result.pushed ? 'pushed' : 'committed') : 'unchanged'} · ${result.files}`)
          }
          await refresh()
        } catch (failure) {
          setError(failure.code === 'private_confirmation_required' ? t('privateNeeded') : failure.message)
        } finally {
          clearInterval(timer)
          setProgress(null)
          setBusy(false)
        }
      }

      const border = UI.border
      const inputStyle = {
        width: '100%',
        boxSizing: 'border-box',
        padding: '7px 10px',
        borderRadius: 6,
        border: `1px solid ${border}`,
        background: 'transparent',
        color: UI.text,
        fontSize: 13,
        marginTop: 4,
      }
      const fieldStyle = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: UI.muted, marginBottom: 10 }
      const rowStyle = { display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, marginBottom: 8 }
      const buttonStyle = (primary) => ({
        padding: '7px 12px',
        borderRadius: 6,
        cursor: busy ? 'wait' : 'pointer',
        border: `1px solid ${primary ? UI.accent : border}`,
        background: primary ? UI.accent : 'transparent',
        color: primary ? '#fff' : UI.text,
        fontSize: 12,
      })
      if (!form) return h('div', { style: { padding: '8px 0', color: UI.muted, fontSize: 12 } }, error || '加载中…')
      const sizes = status?.sizes || {}
      const dirty = Boolean(form && status && JSON.stringify(form) !== JSON.stringify(status.config))
      const messages = [
        progress ? `${t('inProgress')}: ${progress.phase}${progress.total ? ` (${progress.current}/${progress.total})` : ''}` : '',
        error,
        notice,
        status?.lastMessage || '',
      ].filter(Boolean).join('\n')

      return h('div', { style: { padding: '4px 0 0', maxWidth: 'none', color: UI.text, fontSize: 13 } },
        h('div', { style: { color: UI.danger, fontSize: 12, lineHeight: 1.5, marginBottom: 14 } }, t('warning')),
        h('label', { style: fieldStyle },
          h('span', null, t('repoUrl')),
          h('input', { style: inputStyle, value: form.repoUrl || '', onChange: event => setField('repoUrl', event.target.value), placeholder: 'https://gitee.com/owner/repo.git' })),
        h('label', { style: fieldStyle },
          h('span', null, t('token')),
          h('input', { style: inputStyle, type: 'password', value: token, onChange: event => setToken(event.target.value), autoComplete: 'off', placeholder: status?.tokenConfigured ? t('tokenPlaceholder') : '' })),
        h('label', { style: rowStyle },
          h('input', { type: 'checkbox', checked: Boolean(form.autoSync), onChange: event => setField('autoSync', event.target.checked) }),
          t('everyPrefix'),
          h('input', {
            type: 'number',
            min: 1,
            max: 30,
            value: form.everyDays ?? 1,
            onChange: event => setField('everyDays', Number(event.target.value)),
            style: { ...inputStyle, width: 56, margin: '0 4px', padding: '4px 6px' },
          }),
          t('everySuffix')),
        ...[
          ['syncSettings', 'syncSettings', 'settings'],
          ['syncPluginConfigs', 'syncPluginConfigs', 'plugins'],
          ['syncSessions', 'syncSessions', 'sessions'],
        ].map(([key, label, sizeKey]) => h('label', { style: rowStyle, key },
          h('input', { type: 'checkbox', checked: Boolean(form[key]), onChange: event => setField(key, event.target.checked) }),
          t(label),
          h('span', { style: { color: UI.muted, fontSize: 11 } }, gitFormatSize(sizes[sizeKey])))),
        error === t('privateNeeded') && h('label', { style: { ...rowStyle, color: UI.danger } },
          h('input', { type: 'checkbox', checked: confirmPrivate, onChange: event => setConfirmPrivate(event.target.checked) }),
          t('confirmPrivate')),
        h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, margin: '14px 0' } },
          h('button', {
            type: 'button',
            style: buttonStyle(true),
            disabled: busy,
            onClick: () => act(async () => {
              if (token.trim()) {
                await gitApi('token', 'POST', { token: token.trim() })
                setToken('')
              }
              await gitApi('settings', 'PUT', { ...form, force: confirmPrivate })
              return 'saved'
            }),
          }, t('save')),
          dirty && h('span', { style: { color: UI.danger, fontSize: 11 } }, t('unsaved')),
          h('button', {
            type: 'button',
            style: buttonStyle(false),
            disabled: busy,
            onClick: () => act(async () => {
              await gitApi('test', 'POST', { force: confirmPrivate })
              return 'connected'
            }),
          }, t('test')),
          h('button', {
            type: 'button',
            style: buttonStyle(false),
            disabled: busy,
            onClick: () => act(() => gitApi('push', 'POST', { force: confirmPrivate })),
          }, t('push')),
          h('button', {
            type: 'button',
            style: buttonStyle(false),
            disabled: busy,
            onClick: () => {
              if (!confirmPull) {
                setConfirmPull(true)
                return
              }
              setConfirmPull(false)
              void act(() => gitApi('pull', 'POST', { confirm: true, force: confirmPrivate }))
            },
          }, confirmPull ? t('confirmPull') : t('pull')),
          h('button', {
            type: 'button',
            style: { ...buttonStyle(false), color: UI.danger },
            disabled: busy,
            onClick: () => act(() => gitApi('token', 'POST', { token: null })),
          }, t('clearToken'))),
        h('div', { style: { borderTop: `1px solid ${border}`, paddingTop: 8, color: UI.muted, fontSize: 12 } },
          h('div', null,
            `${t('last')}: ${status?.lastRunAt ? new Date(status.lastRunAt).toLocaleString() : t('none')}`,
            status?.lastError ? ` · ${status.lastError}` : ''),
          h('div', { style: { marginTop: 6 } },
            `${t('snapshots')}:`,
            status?.snapshots?.length
              ? status.snapshots.slice(0, 5).map(name => h('span', { key: name, style: { marginLeft: 8 } },
                name,
                h('button', {
                  type: 'button',
                  style: { ...buttonStyle(false), padding: '2px 6px', marginLeft: 4, fontSize: 11 },
                  disabled: busy,
                  onClick: () => {
                    if (restoreName !== name) {
                      setRestoreName(name)
                      return
                    }
                    setRestoreName('')
                    void act(() => gitApi('snapshot/restore', 'POST', { name, confirm: true }))
                  },
                }, restoreName === name ? t('confirmRestore') : t('restore'))))
              : ` ${t('none')}`)),
        h('div', { style: { marginTop: 10 } },
          h('div', { style: { color: UI.text, fontSize: 12, fontWeight: 600, marginBottom: 4 } }, t('messages')),
          h('div', {
            style: {
              width: '100%',
              minHeight: 72,
              maxHeight: 180,
              overflowY: 'auto',
              boxSizing: 'border-box',
              padding: '6px 8px',
              borderRadius: 6,
              border: `1px solid ${border}`,
              background: 'transparent',
              color: UI.text,
              fontSize: 12,
              whiteSpace: 'pre-wrap',
              userSelect: 'text',
            },
          }, messages)))
    }

    function SoundRow({ label, value, disabled, onChange, onPreview }) {
      const incoming = SOUND_OPTIONS.includes(value) ? value : 'off'
      const [selected, setSelected] = useState(incoming)
      useEffect(() => {
        setSelected(SOUND_OPTIONS.includes(value) ? value : 'off')
      }, [value])
      const current = SOUND_OPTIONS.includes(selected) ? selected : 'off'
      const previewDisabled = current === 'off'
      return h('div', { style: { margin: '10px 0' } },
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' } },
          h('span', { style: { fontWeight: 500 } }, label),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 } },
            h('select', {
              'aria-label': label,
              style: SELECT_STYLE,
              value: current,
              disabled: Boolean(disabled),
              onChange: event => {
                const next = event.target.value
                setSelected(next)
                onChange(next)
              },
            }, SOUND_OPTIONS.map(id => h('option', { key: id, value: id }, SOUND_LABELS[id]))),
            h('button', {
              type: 'button',
              'aria-label': `试听${label}`,
              title: previewDisabled ? '当前选择为关闭' : '试听当前所选提示音',
              style: {
                ...SMALL_BUTTON_STYLE,
                opacity: previewDisabled ? 0.45 : 1,
                cursor: previewDisabled ? 'default' : 'pointer',
              },
              disabled: previewDisabled,
              onClick: () => { if (!previewDisabled) onPreview?.(current) },
            }, '试听'))))
    }

    function CatalogPanelIcon() {
      return h('svg', {
        width: 18,
        height: 18,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
      h('rect', { x: 3, y: 3, width: 7, height: 7, rx: 1.5 }),
      h('rect', { x: 14, y: 3, width: 7, height: 7, rx: 1.5 }),
      h('rect', { x: 3, y: 14, width: 7, height: 7, rx: 1.5 }),
      h('rect', { x: 14, y: 14, width: 7, height: 7, rx: 1.5 }))
    }

    function CatalogPanel({ config, manager }) {
      const region = useSynced(config?.catalogRegion, CATALOG_DEFAULT_REGION)
      const [rows, setRows] = useState([])
      const [installed, setInstalled] = useState(new Map())
      const [tab, setTab] = useState('catalog')
      const [checked, setChecked] = useState(false)
      const [query, setQuery] = useState('')
      const [category, setCategory] = useState('')
      const [sort, setSort] = useState('stars')
      const [sortDir, setSortDir] = useState('desc')
      const [compat, setCompat] = useState({})
      const [releaseDates, setReleaseDates] = useState({})
      const releaseScanRef = useRef({ queued: new Set() })
      const [hideIncompatible, setHideIncompatible] = useState(true)
      const [checking, setChecking] = useState(false)
      const [updating, setUpdating] = useState({})
      const [loading, setLoading] = useState(false)
      const [error, setError] = useState('')
      const [lastLog, setLastLog] = useState(null)
      const logEvent = useCallback(text => setLastLog({ at: Date.now(), text }), [])
      const [catalogState, setCatalogState] = useState(null)
      const [busyName, setBusyName] = useState(null)

      const loadCatalog = useCallback(async (refresh) => {
        if (!refresh && catalogRowsCache) {
          setRows(catalogRowsCache)
          setCatalogState({ fetchedAt: 0, stale: false, count: catalogRowsCache.length, region, categories: catalogCategoriesCache, error: '' })
          return
        }
        setLoading(true)
        setError('')
        try {
          const data = await catalogApi(refresh ? '/list?refresh=1' : '/list')
          const nextRows = prepareCatalogRows(Array.isArray(data.rows) ? data.rows : [])
          const nextCategories = data.categories || {}
          catalogRowsCache = nextRows
          catalogCategoriesCache = nextCategories
          setRows(nextRows)
          setCatalogState({
            fetchedAt: data.fetchedAt,
            stale: data.stale,
            count: nextRows.length,
            region: data.region || region,
            categories: nextCategories,
            error: data.error,
          })
          logEvent(`目录已加载：${nextRows.length} 条${data.stale ? '（旧缓存）' : ''}`)
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : String(failure))
          logEvent('目录加载失败')
        } finally {
          setLoading(false)
        }
      }, [logEvent, region])

      const saveRegion = async (next) => {
        if (next === region || loading) return
        setError('')
        try {
          const response = await fetch(CONFIG_URL, {
            method: 'PUT',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ catalogRegion: next }),
          })
          let data = null
          try { data = await response.json() } catch {}
          if (!response.ok || data?.ok === false) throw new Error(data?.error || `HTTP ${response.status}`)
          logEvent(`已切换到${CATALOG_REGION_LABELS[next]}`)
          await loadCatalog(true)
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : String(failure))
        }
      }

      const scanReleaseDates = useCallback(async (targets) => {
        const cached = readReleaseInfo()
        const hitDates = {}
        const hitRequirements = {}
        const queue = []
        for (const row of targets) {
          const spec = String(row.spec || row.name)
          if (!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@[0-9][^\s]*)?$/iu.test(spec)) continue
          const pkg = spec.replace(/@[0-9]+\.[0-9]+\.[0-9]+.*$/u, '')
          if (cached[pkg]) {
            if (cached[pkg].date) hitDates[row.name] = cached[pkg].date
            if (cached[pkg].incompatible) hitRequirements[row.name] = cached[pkg].requirement
          }
          else if (!releaseScanRef.current.queued.has(row.name)) queue.push({ row, pkg })
        }
        if (Object.keys(hitDates).length > 0) {
          setReleaseDates(current => ({ ...hitDates, ...current }))
        }
        const incompatibleNames = Object.keys(hitRequirements)
        if (incompatibleNames.length > 0) {
          setCompat(current => {
            const next = { ...current }
            for (const name of incompatibleNames) {
              if (!next[name]) {
                next[name] = { phase: 'done', ok: false, incompatible: true, reason: `与当前 DSH 0.4 不兼容：要求 ${hitRequirements[name]}` }
              }
            }
            return next
          })
        }
        if (queue.length === 0) return
        for (const item of queue) releaseScanRef.current.queued.add(item.row.name)
        const collected = {}
        let cursor = 0
        const worker = async () => {
          while (cursor < queue.length) {
            const { pkg } = queue[cursor++]
            const info = await npmPackageInfo(pkg)
            if (info.date || info.version) {
              collected[pkg] = { date: info.date, version: info.version, requirement: info.requirement, incompatible: info.incompatible }
            }
          }
        }
        await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker))
        saveReleaseInfo({ ...readReleaseInfo(), ...collected })
        setReleaseDates(current => {
          const next = { ...current }
          for (const { row, pkg } of queue) if (collected[pkg]?.date) next[row.name] = collected[pkg].date
          return next
        })
        setCompat(current => {
          const next = { ...current }
          for (const { row, pkg } of queue) {
            if (collected[pkg]?.incompatible) {
              next[row.name] = { phase: 'done', ok: false, incompatible: true, reason: `与当前 DSH 0.4 不兼容：要求 ${collected[pkg].requirement}` }
            }
          }
          return next
        })
        for (const item of queue) releaseScanRef.current.queued.delete(item.row.name)
      }, [])

      const loadInstalled = useCallback(async () => {
        if (!manager || typeof manager.listBundles !== 'function') {
          setError('插件管理器不可用')
          return null
        }
        try {
          const result = await manager.listBundles({})
          if (result?.ok !== true) throw new Error(result?.error?.message ?? 'listBundles failed')
          const value = result.value
          const listed = Array.isArray(value) ? value : Array.isArray(value?.bundles) ? value.bundles : []
          const entries = []
          for (const row of listed) {
            if ((row.installed !== true && row.enabled !== true) || isOfficialBundle(row)) continue
            const source = `${row.source ?? ''} ${row.install ?? ''}`
            const manual = /link:|github:|file:/iu.test(source) || (row.update !== undefined && row.update !== 'registry')
            const meta = row.meta?.description
            const description = typeof meta === 'string'
              ? meta
              : meta && typeof meta === 'object' ? String(meta.zh || meta.en || '')
                : typeof row.description === 'string' ? row.description : ''
            const err = row.error ?? null
            const bad = Array.isArray(err?.incompatible) && err.incompatible.length > 0
              ? err.incompatible[0]
              : err?.code === 'incompatible-version' ? err : null
            const incompatibleReason = bad
              ? (bad.requirements ? `要求 ${JSON.stringify(bad.requirements)}` : String(bad.message || bad.diagnostic || '与当前 DSH 不兼容'))
              : ''
            entries.push({
              name: row.name,
              version: row.version ?? null,
              manual,
              enabled: row.enabled === true,
              source: row.source ?? '',
              install: row.install ?? '',
              description,
              incompatible: Boolean(incompatibleReason),
              incompatibleReason,
            })
          }
          const saved = readUpdateState()
          setInstalled(new Map(entries.map(row => {
            const hit = saved[row.name]
            const hasUpdate = Boolean(
              hit && hit.latest && row.version
              && String(hit.latest).localeCompare(String(row.version), undefined, { numeric: true, sensitivity: 'base' }) > 0)
            return [row.name, {
              ...row,
              status: hasUpdate ? 'updatable' : '',
              latest: hasUpdate ? hit.latest : null,
              publishedAt: hasUpdate ? hit.publishedAt || null : null,
            }]
          })))
          setChecked(false)
          setError('')
          return entries
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : String(failure))
          return null
        }
      }, [manager])

      const checkUpdates = useCallback(async () => {
        if (!manager || typeof manager.listVersions !== 'function') {
          setError('插件管理器不可用')
          return
        }
        setChecking(true)
        setError('')
        logEvent('正在检查更新…')
        setUpdating({})
        try {
          const entries = await loadInstalled()
          if (entries === null) return
          const next = new Map(entries.map(row => [row.name, {
            ...row,
            status: '',
            latest: null,
            publishedAt: null,
          }]))
          const names = [...next.keys()]
          let cursor = 0
          const worker = async () => {
            while (cursor < names.length) {
              const name = names[cursor++]
              const entry = next.get(name)
              if (entry.manual || !entry.version) continue
              const info = await npmPackageInfo(name)
              let latest = info.version || ''
              let publishedAt = info.date || null
              if (!latest) {
                try {
                  const versions = await manager.listVersions(name, {})
                  const list = versions?.value?.versions
                  const candidate = Array.isArray(list)
                    ? list.find(item => item && item.deprecated === undefined && item.prerelease !== true) ?? list[0]
                    : null
                  latest = candidate?.version || ''
                  publishedAt = candidate?.publishedAt ? String(candidate.publishedAt).slice(0, 10) : null
                } catch {}
              }
              const comparable = latest && entry.version
                ? latest.localeCompare(entry.version, undefined, { numeric: true, sensitivity: 'base' })
                : 0
              next.set(name, {
                ...entry,
                latest: latest || entry.version || null,
                publishedAt,
                status: comparable > 0 ? 'updatable' : '',
              })
            }
          }
          await Promise.all(Array.from({ length: Math.min(4, names.length) }, worker))
          const updatableRows = [...next.values()].filter(row => row.status === 'updatable')
          writeUpdateState(updatableRows.map(row => ({ name: row.name, latest: row.latest, publishedAt: row.publishedAt })))
          setInstalled(next)
          setChecked(true)
          logEvent(updatableRows.length > 0 ? `检查更新完成：${updatableRows.length} 项可更新` : '检查更新完成：全部已是最新版')
        } finally {
          setChecking(false)
        }
      }, [loadInstalled, manager])

      useEffect(() => {
        void loadCatalog(false)
        void loadInstalled()
      }, [loadCatalog, loadInstalled])

      const runAction = async (payload, label) => {
        if (!manager) { setError('插件管理器不可用'); return }
        setBusyName(payload.name || payload.spec || '*')
        setError('')
        const trackUpdate = payload.action === 'update' && Boolean(payload.name)
        if (trackUpdate) {
          setUpdating({ [payload.name]: 'running' })
          logEvent(`正在更新 ${payload.name}…`)
        }
        try {
          let result
          if (payload.action === 'install') {
            const inspected = await manager.inspect(payload.spec, {})
            if (inspected?.ok !== true) throw new Error(inspected?.error?.message ?? 'inspect failed')
            if (inspected.value?.status === 'refused') throw new Error(inspected.value.reason ?? '安装被拒绝')
            result = await manager.installBundle(payload.spec, {})
          } else if (payload.action === 'update') {
            result = await manager.updateBundle(payload.name, payload.version, {})
          } else if (payload.action === 'enable' || payload.action === 'disable') {
            result = await manager.setBundleEnabled(payload.name, payload.action === 'enable')
          } else {
            result = await manager.removeBundle(payload.name)
          }
          if (result?.ok !== true) throw new Error(result?.error?.message ?? `${label}失败`)
          const outcome = result?.value
          if (outcome && typeof outcome === 'object' && (outcome.application === 'failed' || outcome.application === 'cancelled')) {
            const detail = outcome.error?.message || outcome.error?.diagnostic
              || (typeof outcome.packageResult?.output === 'string' ? outcome.packageResult.output.trim().slice(-300) : '')
              || outcome.error?.code || outcome.application
            throw new Error(`${label}未完成：${detail}`)
          }
          if (trackUpdate) setUpdating({ [payload.name]: 'done' })
          logEvent(`${label}完成${trackUpdate ? `：${payload.name}` : ''}`)
           if (payload.action === 'update') {
             if (checked) await checkUpdates()
             else await loadInstalled()
           } else {
             await loadInstalled()
           }
        } catch (failure) {
          if (trackUpdate) setUpdating({ [payload.name]: 'error' })
          setError(failure instanceof Error ? failure.message : String(failure))
        } finally {
          setBusyName(null)
        }
      }

      const updateAll = async () => {
        const pending = [...installed.values()].filter(row => row.status === 'updatable')
        if (pending.length === 0) { logEvent(checked ? '一键更新：没有可更新的插件' : '一键更新：请先检查更新'); return }
        setBusyName('*')
        setError('')
        const initial = {}
        for (const row of pending) initial[row.name] = 'waiting'
        setUpdating(initial)
        const done = []
        for (let index = 0; index < pending.length; index++) {
          const row = pending[index]
          setUpdating(current => ({ ...current, [row.name]: 'running' }))
          logEvent(`一键更新中（${index + 1}/${pending.length}）：${row.name}`)
          try {
            const result = await manager.updateBundle(row.name, row.latest, {})
            if (result?.ok !== true) throw new Error(result?.error?.message ?? 'update failed')
            setUpdating(current => ({ ...current, [row.name]: 'done' }))
            done.push(row.name)
          } catch (failure) {
            setUpdating(current => ({ ...current, [row.name]: 'error' }))
            setError(`${row.name}: ${failure instanceof Error ? failure.message : String(failure)}`)
            break
          }
        }
        logEvent(done.length > 0 ? `一键更新完成（${done.length}/${pending.length}）：${done.join('、')}` : '一键更新未成功')
        setBusyName(null)
        await checkUpdates()
      }

      const categoryLabels = catalogState?.categories ?? {}
      const catalogByName = useMemo(() => new Map(rows.map(row => [row.name, row])), [rows])
      const categories = useMemo(() => Array.from(new Set(rows.map(row => row.category).filter(Boolean)))
        .sort((a, b) => (categoryLabels[a] || a).localeCompare(categoryLabels[b] || b, 'zh-Hans-CN'))
        .slice(0, 16), [rows, catalogState])
      const sortedRows = useMemo(() => {
        const dir = sortDir === 'asc' ? 1 : -1
        return [...rows].sort((a, b) => {
          if (sort === 'name') return a._nameKey < b._nameKey ? -dir : a._nameKey > b._nameKey ? dir : 0
          if (sort === 'downloads') return (Number(a.downloads || 0) - Number(b.downloads || 0)) * dir
          if (sort === 'added') {
            const av = String(releaseDates[a.name] || a._addedKey || '')
            const bv = String(releaseDates[b.name] || b._addedKey || '')
            return av < bv ? -dir : av > bv ? dir : 0
          }
          return (Number(a.stars || 0) - Number(b.stars || 0)) * dir
        })
      }, [rows, sort, sortDir, releaseDates])
      const visibleAll = useMemo(() => {
        const needle = query.trim().toLowerCase()
        return sortedRows
          .filter(row => !category || row.category === category)
          .filter(row => !needle || row._search.includes(needle))
          .slice(0, 60)
      }, [sortedRows, query, category])
      const visible = useMemo(() => hideIncompatible
        ? visibleAll.filter(row => !compat[row.name]?.incompatible)
        : visibleAll, [visibleAll, hideIncompatible, compat])
      const visibleKeys = visibleAll.slice(0, 30).map(row => row.name).join('\n')
      useEffect(() => {
        if (tab === 'catalog') {
          void scanReleaseDates(visibleAll.slice(0, 30))
        }
      }, [visibleKeys, tab]) // eslint-disable-line react-hooks/exhaustive-deps

      const staleError = catalogState?.stale && catalogState.error
        ? `刷新失败，显示上次缓存：${catalogState.error === 'This operation was aborted' ? '请求已中断' : catalogState.error}`
        : ''
      const noticeText = error || staleError || formatLog(lastLog)
      const noticeIsError = Boolean(error || staleError)

      const badge = (text, tone) => h('span', {
        style: {
          padding: '2px 6px', borderRadius: 4, fontSize: 11,
          color: tone === 'accent' ? UI.accent : tone === 'danger' ? UI.danger : UI.muted,
          border: `1px solid ${UI.border}`,
        },
      }, text)

      return h('div', {
        style: {
          height: '100%',
          minHeight: 0,
          flex: '1 1 auto',
          overflowY: 'auto',
          overflowX: 'hidden',
          boxSizing: 'border-box',
          padding: 16,
          paddingBottom: 32,
          maxWidth: 980,
          color: UI.text,
          fontSize: 13,
        },
      },
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 24, flexWrap: 'wrap' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' } },
            h('h2', { style: { margin: 0, fontSize: 18, fontWeight: 600 } }, '精简插件市场'),
            h('button', {
              type: 'button',
              style: SMALL_BUTTON_STYLE,
              disabled: loading,
              onClick: () => { void loadCatalog(true); void loadInstalled() },
            }, loading ? '加载中…' : '刷新目录'),
            h('button', {
              type: 'button',
              style: SMALL_BUTTON_STYLE,
              disabled: busyName !== null,
              onClick: () => { void checkUpdates() },
            }, '检查更新'),
            h('button', {
              type: 'button',
              style: SMALL_BUTTON_STYLE,
              disabled: busyName !== null || ![...installed.values()].some(row => row.status === 'updatable'),
              onClick: () => { void updateAll() },
            }, '一键更新')),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('button', {
              type: 'button',
              style: { ...SMALL_BUTTON_STYLE, borderColor: tab === 'catalog' ? UI.accent : UI.border },
              onClick: () => { setTab('catalog'); setError('') },
            }, '目录'),
            h('button', {
              type: 'button',
              style: { ...SMALL_BUTTON_STYLE, borderColor: tab === 'installed' ? UI.accent : UI.border },
              onClick: () => { setTab('installed'); setQuery(''); setCategory(''); setError('') },
            }, `已安装 (${installed.size})`),
            h('select', {
              value: region,
              disabled: loading,
              'aria-label': '插件目录来源',
              title: '插件目录来源',
              style: SELECT_STYLE,
              onChange: event => { void saveRegion(event.currentTarget.value) },
            },
            h('option', { value: 'global' }, '全球'),
            h('option', { value: 'china' }, '中国大陆')))),
        h('div', { style: { margin: '8px 0', fontSize: 12, color: UI.muted, minHeight: 18, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' } },
          h('span', {}, tab === 'catalog'
            ? (catalogState
              ? `${catalogState.count} 条目录${catalogState.stale ? '（缓存可能过期）' : ''} · 显示前 ${visible.length} 条`
              : '正在加载目录…')
            : `已安装 ${installed.size} 个插件`),
          h('span', { style: { color: noticeIsError ? UI.danger : UI.muted } }, noticeText)),
        tab === 'catalog'
          ? h('div', { key: 'catalog', 'data-catalog-tab': 'catalog' },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 12 } },
          h('input', {
            type: 'search',
            placeholder: '搜索插件名称、作者或简介…',
            value: query,
            onChange: event => setQuery(String(event.target?.value ?? '')),
            style: { flex: '1 1 260px', height: 28, lineHeight: '18px', boxSizing: 'border-box', padding: '4px 10px', borderRadius: 6, border: `1px solid ${UI.border}`, background: 'transparent', color: UI.text, fontSize: 12 },
          }),
          h('select', { value: sort, onChange: event => setSort(event.currentTarget.value), style: SELECT_STYLE },
            h('option', { value: 'stars' }, '按 Star'),
            h('option', { value: 'downloads' }, '按下载量'),
            h('option', { value: 'name' }, '按名称'),
            h('option', { value: 'added' }, '按更新时间')),
          h('button', {
            type: 'button',
            style: SMALL_BUTTON_STYLE,
            onClick: () => { setSortDir(sortDir === 'desc' ? 'asc' : 'desc') },
          }, sortDir === 'desc' ? '降序 ↓' : '升序 ↑'),
          h('button', {
            type: 'button',
            style: { ...SMALL_BUTTON_STYLE, borderColor: hideIncompatible ? UI.accent : UI.border },
            onClick: () => { setHideIncompatible(!hideIncompatible) },
          }, hideIncompatible ? '显示不兼容' : '隐藏不兼容')),
        categories.length > 0
          ? h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 12 } },
            h('button', {
              key: '__all__',
              type: 'button',
              style: { ...SMALL_BUTTON_STYLE, borderColor: category === '' ? UI.accent : UI.border },
              onClick: () => { setCategory('') },
            }, '全部'),
            ...categories.map(item => h('button', {
              key: item,
              type: 'button',
              style: { ...SMALL_BUTTON_STYLE, borderColor: category === item ? UI.accent : UI.border },
              onClick: () => { setCategory(category === item ? '' : item) },
            }, categoryLabels[item] || item)))
          : null,
        ...visible.map(row => {
          const inst = installed.get(row.name) || installed.get(String(row.name).split('#').pop())
          const busy = busyName !== null && (busyName === '*' || busyName === row.name)
          const compatState = compat[row.name]
          const blocked = compatState?.phase === 'done' && compatState.incompatible === true
          return h('div', {
            key: `${row.name}::${row.owner || ''}::${row.url || ''}`,
            style: { padding: '10px 12px', marginBottom: 8, borderRadius: 8, border: `1px solid ${blocked ? UI.danger : UI.border}`, background: UI.surface },
          },
          h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' } },
            h('div', { style: { flex: '1 1 320px', minWidth: 0 } },
              h('div', { style: { fontWeight: 600, fontSize: 14 } }, row.name, ' ',
                row.version ? h('span', { style: { color: UI.muted, fontSize: 11, fontWeight: 400 } }, `v${row.version}`) : null,
                row.owner ? h('span', { style: { color: UI.muted, fontSize: 11, fontWeight: 400, marginLeft: 8 } }, `by ${row.owner}`) : null,
                row.url ? h('a', {
                  href: row.url,
                  target: '_blank',
                  rel: 'noreferrer',
                  style: { color: UI.accent, fontSize: 11, fontWeight: 400, marginLeft: 8 },
                }, '主页') : null),
              h('div', { style: { color: UI.muted, fontSize: 12, margin: '4px 0' } }, catalogDescription(row.description)),
              h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                row.category ? badge(categoryLabels[row.category] || row.category) : null,
                row.stars ? badge(`★ ${catalogCount(row.stars)}`) : null,
                row.downloads ? badge(`↓ ${catalogCount(row.downloads)}`) : null,
                releaseDates[row.name]
                  ? badge(`更新于 ${releaseDates[row.name]}`)
                  : row.added ? badge(`收录 ${String(row.added).slice(0, 10)}`) : null,
                inst ? badge('已安装') : null,
                blocked
                  ? badge(`不兼容当前 DSH · ${String(compatState.reason || '').replace(/^与当前 DSH 0\.4 不兼容：/u, '')}`, 'danger')
                  : null,
                row.engines?.dsh ? badge(`DSH ${row.engines.dsh}`) : null)),
            h('div', { style: { display: 'flex', gap: 6, alignItems: 'flex-start', alignSelf: 'flex-start', flex: '0 0 auto', flexWrap: 'wrap' } },
              !inst
                ? h('div', { style: { display: 'flex', gap: 6, alignItems: 'flex-start', flexWrap: 'wrap' } },
                  h('button', {
                    type: 'button',
                    style: SMALL_BUTTON_STYLE,
                    disabled: busy || blocked || !(row.spec || row.name),
                    title: blocked ? '与当前 DSH 不兼容' : '',
                    onClick: () => { void runAction({ action: 'install', spec: row.spec || row.name }, '安装') },
                  }, busy ? '处理中…' : '安装'))
                : badge('已安装'))))
        })) : h('div', { key: 'installed', 'data-catalog-tab': 'installed' },
          Object.keys(updating).length > 0
            ? h('div', { style: { margin: '0 0 12px', fontSize: 12, color: UI.muted, lineHeight: 1.6 } },
              ...['waiting', 'running', 'done', 'error'].map(phase => {
                const names = Object.entries(updating).filter(([, value]) => value === phase).map(([name]) => name)
                const label = { waiting: '待更新', running: '更新中', done: '已更新', error: '失败' }[phase]
                return names.length > 0
                  ? h('div', { key: phase, style: phase === 'error' ? { color: UI.danger } : undefined }, `${label}：${names.join('、')}`)
                  : null
              }))
            : null,
          ...[...installed.values()].sort((a, b) => String(a.name).localeCompare(String(b.name))).map(row => {
            const busy = busyName !== null && (busyName === '*' || busyName === row.name)
            const detail = catalogByName.get(row.name) || catalogByName.get(String(row.name).split('#').pop())
            const description = catalogDescription(detail?.description) || row.description || '暂无插件说明'
            const homepage = detail?.url || homepageFromSource(row.source || row.install, row.name)
            const updateState = updating[row.name]
            const updateLabel = updateState === 'running'
              ? '更新中…'
              : updateState === 'done' ? '已更新'
                : row.status === 'updatable' ? `可更新到 ${row.latest}` : ''
            return h('div', {
              key: row.name,
              style: { padding: '10px 12px', marginBottom: 8, borderRadius: 8, border: `1px solid ${row.incompatible ? UI.danger : UI.border}`, background: UI.surface },
            },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' } },
              h('div', { style: { flex: '1 1 300px', minWidth: 0 } },
                h('div', { style: { fontWeight: 600, fontSize: 14 } }, row.name, ' ',
                  row.version ? h('span', { style: { color: UI.muted, fontSize: 11, fontWeight: 400 } }, `v${row.version}`) : null,
                  detail?.owner ? h('span', { style: { color: UI.muted, fontSize: 11, fontWeight: 400, marginLeft: 8 } }, `by ${detail.owner}`) : null,
                  homepage ? h('a', { href: homepage, target: '_blank', rel: 'noreferrer', style: { color: UI.accent, fontSize: 11, fontWeight: 400, marginLeft: 8 } }, '主页') : null),
                description ? h('div', { style: { color: UI.muted, fontSize: 12, margin: '4px 0' } }, description) : null,
                h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 } },
                  row.incompatible
                    ? badge(`不兼容当前 DSH · 要求 ${row.incompatibleReason || '未知版本范围'}`, 'danger')
                    : null,
                  row.publishedAt ? badge(`最新版发布于 ${row.publishedAt}`) : null)),
              h('div', { style: { display: 'flex', gap: 6, alignItems: 'flex-start', alignSelf: 'flex-start', flex: '0 0 auto', flexWrap: 'wrap' } },
                updateLabel
                  ? h('button', {
                    type: 'button',
                    style: row.status === 'updatable' || updateState === 'running'
                      ? BLUE_BUTTON_STYLE
                      : { ...BLUE_BUTTON_STYLE, opacity: 0.6 },
                    disabled: busy || row.incompatible || row.status !== 'updatable',
                    onClick: () => { void runAction({ action: 'update', name: row.name, version: row.latest }, '更新') },
                  }, updateLabel)
                  : null,
                h('button', {
                  type: 'button',
                  style: row.enabled
                    ? { ...SMALL_BUTTON_STYLE, background: UI.primaryFill, color: UI.primaryText, borderColor: UI.primaryFill }
                    : SMALL_BUTTON_STYLE,
                  disabled: busy,
                  onClick: () => { void runAction({ action: row.enabled ? 'disable' : 'enable', name: row.name }, row.enabled ? '停用' : '启用') },
                }, row.enabled ? '停用' : '启用'),
                h('button', {
                  type: 'button',
                  style: { ...SMALL_BUTTON_STYLE, color: UI.danger },
                  disabled: busy,
                  onClick: () => { void runAction({ action: 'uninstall', name: row.name }, '卸载') },
                }, '卸载'))))
          })))
    }

    function createSettingsPage(config, gitT) {
      return function SettingsPage() {
        const soundDone = useSynced(config?.notifySoundDone, SOUND_DEFAULTS.notifySoundDone)
        const soundFailed = useSynced(config?.notifySoundFailed, SOUND_DEFAULTS.notifySoundFailed)
        const soundAttention = useSynced(config?.notifySoundAttention, SOUND_DEFAULTS.notifySoundAttention)
        const notifyVolume = useSynced(config?.notifyVolume, SOUND_VOLUME_RANGE.default)
        const [volumeDraft, setVolumeDraft] = useState(null)
        const shownVolume = volumeDraft === null ? notifyVolume : volumeDraft
        const [busy, setBusy] = useState(false)
        const [error, setError] = useState('')
        const [notice, setNotice] = useState('')
        const previewPlayer = useRef(null)
        const volumeRef = useRef(shownVolume)
        const busyRef = useRef(false)
        const pendingRef = useRef(null)
        const volumeTimer = useRef(null)
        volumeRef.current = shownVolume
        useEffect(() => () => {
          try { previewPlayer.current?.dispose() } catch {}
          previewPlayer.current = null
          if (volumeTimer.current) clearTimeout(volumeTimer.current)
          volumeTimer.current = null
        }, [])
        useEffect(() => {
          if (volumeDraft !== null && notifyVolume === volumeDraft) setVolumeDraft(null)
        }, [notifyVolume, volumeDraft])
        const preview = (choice) => {
          if (!SOUND_OPTIONS.includes(choice) || choice === 'off') return
          try {
            if (!previewPlayer.current) previewPlayer.current = createSoundPlayer(() => volumeRef.current)
            previewPlayer.current.play(choice)
          } catch (failure) {
            console.warn(`[${PLUGIN_ID}] sound preview failed:`, failure)
          }
        }
        const save = async (patch) => {
          if (busyRef.current) {
            pendingRef.current = { ...(pendingRef.current || {}), ...patch }
            return
          }
          busyRef.current = true
          setBusy(true)
          setError('')
          setNotice('')
          try {
            const response = await fetch(CONFIG_URL, {
              method: 'PUT',
              credentials: 'same-origin',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(patch),
            })
            let data = null
            try { data = await response.json() } catch {}
            if (!response.ok || data?.ok === false) throw new Error(data?.error || `HTTP ${response.status}`)
            setNotice('已保存')
            if (Object.hasOwn(patch, 'notifyVolume')) preview(soundDone)
          } catch (failure) {
            setError(failure instanceof Error ? failure.message : String(failure))
          } finally {
            busyRef.current = false
            setBusy(false)
            const pending = pendingRef.current
            pendingRef.current = null
            if (pending) void save(pending)
          }
        }
        const commitVolume = (value) => {
          if (volumeTimer.current) {
            clearTimeout(volumeTimer.current)
            volumeTimer.current = null
          }
          void save({ notifyVolume: value })
        }
        const scheduleVolume = (value) => {
          setVolumeDraft(value)
          if (volumeTimer.current) clearTimeout(volumeTimer.current)
          volumeTimer.current = setTimeout(() => {
            volumeTimer.current = null
            commitVolume(value)
          }, 250)
        }
        const sectionTitle = (text) => h('h3', { style: { margin: '0 0 6px', fontSize: 14, fontWeight: 600 } }, text)
        return h('div', { style: { padding: 16, maxWidth: 820, color: UI.text, fontSize: 13 } },
          h('h2', { style: { margin: '0 0 6px', fontSize: 18, fontWeight: 600 } }, 'DSH 综合套件'),
          h('div', { style: { minHeight: 18, margin: '8px 0', fontSize: 12, color: error ? UI.danger : UI.muted } }, busy ? '保存中…' : error || notice),
          h('hr', { style: HR_STYLE }),
          sectionTitle('提示音'),
          h(SoundRow, {
            label: '任务完成',
            value: soundDone,
            disabled: busy,
            onChange: value => { void save({ notifySoundDone: value }) },
            onPreview: preview,
          }),
          h(SoundRow, {
            label: '任务失败',
            value: soundFailed,
            disabled: busy,
            onChange: value => { void save({ notifySoundFailed: value }) },
            onPreview: preview,
          }),
          h(SoundRow, {
            label: '需要你操作',
            value: soundAttention,
            disabled: busy,
            onChange: value => { void save({ notifySoundAttention: value }) },
            onPreview: preview,
          }),
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', margin: '10px 0' } },
            h('label', { htmlFor: `${PLUGIN_ID}-volume`, style: { fontWeight: 500 } }, '总音量'),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
              h('input', {
                id: `${PLUGIN_ID}-volume`,
                type: 'range',
                min: SOUND_VOLUME_RANGE.min,
                max: SOUND_VOLUME_RANGE.max,
                step: 10,
                value: shownVolume,
                onChange: event => scheduleVolume(Number(event.target.value)),
                onPointerUp: event => commitVolume(Number(event.currentTarget.value)),
                onKeyUp: event => commitVolume(Number(event.currentTarget.value)),
                onBlur: event => commitVolume(Number(event.currentTarget.value)),
                style: { width: 140, accentColor: UI.accent, cursor: 'pointer' },
              }),
              h('span', { style: { color: UI.muted, fontSize: 12, minWidth: 42, textAlign: 'right' } }, `${shownVolume}%`))),
          h('hr', { style: HR_STYLE }),
          sectionTitle('Git 同步'),
          h(GitSettingsSection, { t: gitT }),
          h('hr', { style: HR_STYLE }),
          sectionTitle('其它'),
          ...['自动最大宽度', '标题栏重启', '会话删除', '精简插件市场'].map(label => h('div', {
            key: label,
            style: { margin: '6px 0', color: UI.muted, fontSize: 12 },
          }, `${label} · 已启用`)))
      }
    }

    return {
      inject: ['slots', 'locale', 'sessions', 'uiSession', 'uiSession:sessionStatus', 'contextMenus', 'remote', 'remote.pluginManager'],
      apply(ctx, config) {
        const cfg = config || {}
        const sessionRef = { current: null }
        function SessionTracker({ sessionId }) {
          useEffect(() => {
            const next = typeof sessionId === 'string' ? sessionId : null
            sessionRef.current = next
            return () => { if (sessionRef.current === next) sessionRef.current = null }
          }, [sessionId])
          return null
        }
        let gitT = key => GIT_ZH[key] || key
        try {
          if (typeof ctx.locale?.register === 'function') {
            ctx.locale.register('dsh-git-sync', 'zh', GIT_ZH)
            ctx.locale.register('dsh-git-sync', 'en', GIT_EN)
            const bound = typeof ctx.locale.bind === 'function' ? ctx.locale.bind('dsh-git-sync') : null
            if (bound) gitT = key => bound(key) || GIT_ZH[key] || key
          }
        } catch {}

        const SettingsPage = createSettingsPage(cfg, gitT)
        ctx.effect(() => {
          const dispose = ctx.slots.inject('settings.section', () => ctx.slots.register({
            name: 'settings.section',
            id: PLUGIN_ID,
            order: 90,
            label: () => 'DSH 综合套件',
          }, SettingsPage))
          return () => { if (typeof dispose === 'function') dispose() }
        }, 'dsh-combo-kit: settings section')

        ctx.effect(() => {
          const dispose = ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
            name: 'conversation.session.header.utilities',
            id: `${PLUGIN_ID}.session-tracker`,
            order: 10000,
          }, SessionTracker))
          return () => { if (typeof dispose === 'function') dispose() }
        }, 'dsh-combo-kit: session tracker')
        ctx.effect(() => restorePendingRefresh(ctx), 'dsh-combo-kit: refresh session restore')

        const start = (label, starter) => {
          ctx.effect(() => {
            try {
              return starter() || (() => {})
            } catch (error) {
              console.warn(`[${PLUGIN_ID}] ${label} failed to start:`, error)
              return () => {}
            }
          }, `${PLUGIN_ID}: ${label}`)
        }
        start('scenario sounds', () => startNotifySound(ctx, cfg))
        start('auto width', () => startAutoWidth())
        start('titlebar restart', () => startRestartTitlebar(() => sessionRef.current))
        start('session delete', () => startSessionDelete(ctx))
        start('plugin catalog panel', () => {
          const disposers = [
            ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
              name: 'sidebar.panellist',
              id: CATALOG_PANEL_ID,
              order: 2,
              label: () => '精简插件市场',
            }, CatalogPanelIcon)),
            ctx.slots.inject('main', () => ctx.slots.register({
              name: 'main',
              key: CATALOG_PANEL_ID,
            }, props => h(CatalogPanel, { ...props, config: cfg, manager: ctx.remote?.pluginManager }))),
          ]
          return () => {
            for (const dispose of disposers.reverse()) {
              try { dispose() } catch {}
            }
          }
        })
      },
      __internals: {
        computeSoundTransitions,
        startNotifySound,
        autoWidthCss,
        SOUND_OPTIONS,
        SOUND_DEFAULTS,
        SOUND_CUES,
        SOUND_VOLUME_RANGE,
        soundVolumeMultiplier,
        createSoundPlayer,
        projectLabel,
        groupTrashRows,
        createBatchSelectionScene,
        gitApi,
        GIT_API,
        readRefreshMarker,
        writeRefreshMarker,
        clearRefreshMarker,
        restorePendingRefresh,
      },
    }
  },
})
