import { useState } from 'react'
import { useWindowStore } from '../store/windowStore'
import { useMemoStore } from '../store/memoStore'
import SyncSettings from './SyncSettings'
import TrashBin from './TrashBin'

function TitleBar() {
  const { isPinned, togglePin } = useWindowStore()
  const { todayFilter, setTodayFilter } = useMemoStore()
  const [showSyncSettings, setShowSyncSettings] = useState(false)
  const [showTrashBin, setShowTrashBin] = useState(false)

  const handleClose = () => {
    window.electronAPI.window.minimize()
  }

  return (
    <>
      <div className="drag-region flex h-9 shrink-0 items-center justify-between rounded-t-[11px] border-b border-slate-200 bg-[#fafafa] px-3 dark:bg-[#0f172a]">
        {/* 品牌区域 */}
        <div className="flex items-center gap-2">
          <svg className="w-4 h-4 text-indigo-500 dark:text-indigo-400" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <rect x="2" y="1" width="10" height="13" rx="1.5" />
            <path d="M5 5h6M5 8h6M5 11h4" />
            <path d="M12 4l2 2-4 4-2-1 1-2 3-3z" fill="currentColor" stroke="none" className="text-indigo-500 dark:text-indigo-400" />
          </svg>
          <span className="text-[13px] font-medium text-slate-700 tracking-tight select-none">专注备忘</span>
        </div>

        {/* 工具按钮组 */}
        <div className="no-drag flex items-center gap-0.5">
          {/* 今日待办筛选（会话态，不持久化） */}
          <button
            onClick={() => setTodayFilter(!todayFilter)}
            className={`p-1.5 rounded-md hover:bg-slate-100 transition-colors cursor-pointer ${
              todayFilter ? 'text-amber-500' : 'text-slate-400 hover:text-slate-700'
            }`}
            title={todayFilter ? '显示全部待办' : '只看今日待办'}
            aria-label={todayFilter ? '显示全部待办' : '只看今日待办'}
            aria-pressed={todayFilter}
          >
            <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill={todayFilter ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M6 18l-1.4 1.4M19.4 4.6L18 6" />
            </svg>
          </button>

          {/* 回收站 */}
          <button
            onClick={() => setShowTrashBin(true)}
            className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
            title="回收站"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="3 6 5 6 21 6" />
              <path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6" />
              <path d="M10 11v6M14 11v6" />
              <path d="M9 6V4a1 1 0 011-1h4a1 1 0 011 1v2" />
            </svg>
          </button>

          {/* 设置 */}
          <button
            onClick={() => setShowSyncSettings(true)}
            className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
            title="同步设置"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.07 4.93l-1.41 1.41M4.93 4.93l1.41 1.41M12 2v2M12 20v2M20 12h2M2 12h2M19.07 19.07l-1.41-1.41M4.93 19.07l1.41-1.41" />
            </svg>
          </button>

          {/* 置顶 */}
          <button
            onClick={togglePin}
            className={`p-1.5 rounded-md hover:bg-slate-100 transition-colors cursor-pointer ${
              isPinned ? 'text-indigo-500 dark:text-indigo-400' : 'text-slate-400 hover:text-slate-700'
            }`}
            title={isPinned ? '取消置顶' : '始终置顶'}
          >
            <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill={isPinned ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 2l2.4 6H20l-4.8 3.6 1.8 6L12 14.4 7 17.6l1.8-6L4 8h5.6z" />
            </svg>
          </button>

          {/* 隐藏到托盘 */}
          <button
            onClick={handleClose}
            className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
            title="隐藏到托盘"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2" strokeLinecap="round">
              <path d="M5 12h14" />
            </svg>
          </button>
        </div>
      </div>

      {showSyncSettings && (
        <SyncSettings onClose={() => setShowSyncSettings(false)} />
      )}

      {showTrashBin && (
        <TrashBin
          onClose={() => setShowTrashBin(false)}
          onRestored={() => window.location.reload()}
        />
      )}
    </>
  )
}

export default TitleBar
