import { useEffect, useRef, useState } from 'react'
import TitleBar from './components/TitleBar'
import MemoInput from './components/MemoInput'
import MemoList from './components/MemoList'
import { useMemoStore } from './store/memoStore'
import { subscribeThemeMode } from './utils/theme'

declare global {
  interface Window {
    electronAPI: import('../preload/index').ElectronAPI
  }
}

const INPUT_PANEL_HEIGHT_KEY = 'memo-input-panel-height'
const DEFAULT_INPUT_PANEL_HEIGHT = 90

function getSavedInputPanelHeight(): number {
  const saved = localStorage.getItem(INPUT_PANEL_HEIGHT_KEY)
  if (saved) {
    const n = parseInt(saved, 10)
    if (n >= 60 && n <= 300) return n
  }
  return DEFAULT_INPUT_PANEL_HEIGHT
}

function App() {
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const { loadMemos, memos, isSearchOpen, openSearch, closeSearch } = useMemoStore()
  const [focusedMemoId, setFocusedMemoId] = useState<string | null>(null)
  const [inputPanelHeight, setInputPanelHeight] = useState(getSavedInputPanelHeight)
  const [hasPendingImages, setHasPendingImages] = useState(false)
  const [reminderNotice, setReminderNotice] = useState('')
  const reminderNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    loadMemos()
    const unsubscribeTheme = subscribeThemeMode()

    const unsubscribeFocus = window.electronAPI.window.onFocusInput(() => {
      inputRef.current?.focus()
    })

    const unsubscribeSync = window.electronAPI.sync.onComplete((result) => {
      if (result.pulled) loadMemos()
    })
    const unsubscribeReminder = window.electronAPI.reminder.onFallback((payload) => {
      setReminderNotice(payload.body || payload.title)
      if (reminderNoticeTimerRef.current) clearTimeout(reminderNoticeTimerRef.current)
      reminderNoticeTimerRef.current = setTimeout(() => {
        setReminderNotice('')
        reminderNoticeTimerRef.current = null
      }, 8000)
    })
    const handleOnline = () => window.electronAPI.sync.online()
    window.addEventListener('online', handleOnline)

    return () => {
      unsubscribeTheme()
      unsubscribeFocus()
      unsubscribeSync()
      unsubscribeReminder()
      if (reminderNoticeTimerRef.current) clearTimeout(reminderNoticeTimerRef.current)
      window.removeEventListener('online', handleOnline)
    }
  }, [loadMemos])

  useEffect(() => {
    if (focusedMemoId && !memos.some(memo => memo.id === focusedMemoId && !memo.deleted)) {
      setFocusedMemoId(null)
    }
  }, [focusedMemoId, memos])

  const prevSearchOpenRef = useRef(isSearchOpen)
  useEffect(() => {
    // 关闭搜索后把焦点交回新建待办输入框，避免焦点丢失
    if (prevSearchOpenRef.current && !isSearchOpen) inputRef.current?.focus()
    prevSearchOpenRef.current = isSearchOpen
  }, [isSearchOpen])

  useEffect(() => {
    const handleWindowKeyDown = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase()
      const isCtrlW = event.ctrlKey && !event.altKey && !event.metaKey && key === 'w'
      const isCtrlF = event.ctrlKey && !event.altKey && !event.metaKey && key === 'f'

      if (isCtrlF) {
        if (document.querySelector('[data-modal]') || event.defaultPrevented || event.isComposing) return
        event.preventDefault()
        if (focusedMemoId) setFocusedMemoId(null)
        openSearch()
        return
      }

      const target = event.target instanceof HTMLElement ? event.target : null
      const isEditing = Boolean(target?.closest('input, textarea, select, [contenteditable="true"]'))

      // 输入文本或操作弹窗时，不抢占其快捷键；同时阻止 Ctrl + W 触发默认关闭行为。
      if (isEditing || document.querySelector('[data-modal]')) {
        if (isCtrlW) event.preventDefault()
        return
      }

      if (event.defaultPrevented || event.isComposing || (event.key !== 'Escape' && !isCtrlW)) return

      event.preventDefault()
      if (event.key === 'Escape') {
        if (focusedMemoId) {
          setFocusedMemoId(null)
          return
        }
        if (isSearchOpen) {
          closeSearch()
          return
        }
      }
      void window.electronAPI.window.hide()
    }

    window.addEventListener('keydown', handleWindowKeyDown)
    return () => window.removeEventListener('keydown', handleWindowKeyDown)
  }, [focusedMemoId, isSearchOpen, openSearch, closeSearch])

  const handleSnapToEdge = () => {
    window.electronAPI.window.snapToEdge()
  }

  const handleResizeStart = (e: React.MouseEvent) => {
    e.preventDefault()
    const startY = e.clientY
    const startH = inputPanelHeight

    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'ns-resize'

    const onMove = (ev: MouseEvent) => {
      const delta = ev.clientY - startY
      const newH = Math.min(300, Math.max(60, startH + delta))
      setInputPanelHeight(newH)
    }

    const onUp = (ev: MouseEvent) => {
      document.body.style.userSelect = ''
      document.body.style.cursor = ''
      const delta = ev.clientY - startY
      const newH = Math.min(300, Math.max(60, startH + delta))
      localStorage.setItem(INPUT_PANEL_HEIGHT_KEY, String(newH))
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
    }

    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }

  return (
    <div className={`window-shell${focusedMemoId ? ' memo-focus-active' : ''}`}>
      <TitleBar />

      {/* 输入区域（高度可拖拽） */}
      <div
        className={`memo-composer${hasPendingImages ? ' memo-composer-expanded' : ''}`}
        style={{ '--memo-input-panel-height': `${inputPanelHeight}px` } as React.CSSProperties}
      >
        <div className="memo-input-panel" style={{ minHeight: inputPanelHeight, flexShrink: 0, display: 'flex', flexDirection: 'column' }}>
          <MemoInput
            inputRef={inputRef}
            inputPanelHeight={inputPanelHeight}
            onPendingImagesChange={setHasPendingImages}
          />
        </div>

        {/* 拖拽分隔条 */}
        <div
          onMouseDown={handleResizeStart}
          className="memo-input-divider h-1.5 flex-shrink-0 bg-slate-100 hover:bg-indigo-100 flex items-center justify-center transition-colors group"
          style={{ cursor: 'ns-resize' }}
          title="拖动调整输入区大小"
        >
          <div className="w-8 h-0.5 rounded-full bg-slate-300 group-hover:bg-indigo-400 transition-colors" />
        </div>
      </div>

      <MemoList focusedMemoId={focusedMemoId} onFocusMemoChange={setFocusedMemoId} />

      {reminderNotice && (
        <button
          type="button"
          onClick={() => setReminderNotice('')}
          role="status"
          title="点击关闭"
          className="fixed bottom-10 left-1/2 z-50 max-w-[80%] -translate-x-1/2 truncate rounded-xl bg-amber-600 px-3 py-1.5 text-xs text-white shadow-lg cursor-pointer"
        >
          ⏰ 提醒：{reminderNotice}
        </button>
      )}

      {/* 吸附按钮 */}
      <button
        onClick={handleSnapToEdge}
        className="memo-snap-button absolute bottom-2 left-2 p-1 rounded-md text-slate-300 hover:text-slate-500 hover:bg-slate-100 transition-colors cursor-pointer"
        title="吸附到边缘"
      >
        <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M13 5l7 7-7 7M5 5l7 7-7 7" />
        </svg>
      </button>
    </div>
  )
}

export default App
