import { useRef, useState, useEffect } from 'react'
import { useMemoStore } from '../store/memoStore'
import { MemoSortOrder, Priority } from '../../shared/types'

type TagExpandLevel = 'collapsed' | 'preview' | 'full'

const TAGS_LINE_HEIGHT = 26
const TAGS_COLLAPSED_MAX_HEIGHT = TAGS_LINE_HEIGHT
const TAGS_PREVIEW_MAX_HEIGHT = TAGS_LINE_HEIGHT * 3

// 重要等级循环切换：信号条颜色即当前筛选态
const priorityCycle: { value: Priority | 'all'; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'important', label: '重要' },
  { value: 'unimportant', label: '不重要' }
]

// 单个方格用颜色表示重要等级筛选状态
function PriorityBarsIcon({ filter }: { filter: Priority | 'all' }) {
  const color = filter === 'important'
    ? 'fill-red-500'
    : filter === 'unimportant'
      ? 'fill-green-500'
      : 'fill-slate-400'
  return (
    <svg className="h-4 w-4" viewBox="0 0 14 14" aria-hidden="true">
      <rect x="2" y="2" width="10" height="10" rx="2.5" className={color} />
    </svg>
  )
}

// 排序图标：倒序（向下箭头 + 上宽下窄） / 顺序（向上箭头 + 上窄下宽）
function SortOrderIcon({ order }: { order: MemoSortOrder }) {
  if (order === 'asc') {
    return (
      <svg className="h-4 w-4 text-indigo-500" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4.5 13V3" />
        <path d="M2.3 5.5 4.5 3l2.2 2.5" />
        <path d="M8.5 4h2" />
        <path d="M8.5 8h3.5" />
        <path d="M8.5 12h5" />
      </svg>
    )
  }
  return (
    <svg className="h-4 w-4 text-slate-400" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4.5 3v10" />
      <path d="M2.3 10.5 4.5 13l2.2-2.5" />
      <path d="M8.5 4h5" />
      <path d="M8.5 8h3.5" />
      <path d="M8.5 12h2" />
    </svg>
  )
}

const tagButtonBase =
  'inline-flex h-[22px] items-center align-top mr-0.5 px-1.5 text-[11px] rounded-md border transition-colors cursor-pointer'

function FilterBar() {
  const {
    priorityFilter,
    setPriorityFilter,
    tagFilter,
    setTagFilter,
    todayFilter,
    setTodayFilter,
    sortOrder,
    setSortOrder,
    getAllTags
  } = useMemoStore()
  const allTags = getAllTags()
  // 当前选中的标签若已不在标签列表中（如最后一条未完成待办被完成），仍保留显示以便取消勾选
  const visibleTags = tagFilter && !allTags.includes(tagFilter) ? [tagFilter, ...allTags] : allTags
  const allTagsKey = visibleTags.join('\u0000')
  const [tagExpandLevel, setTagExpandLevel] = useState<TagExpandLevel>('collapsed')
  const [tagOverflow, setTagOverflow] = useState({ needsPreview: false, needsFull: false })
  const tagsRef = useRef<HTMLDivElement>(null)

  const showExpandControls = tagExpandLevel !== 'collapsed'

  useEffect(() => {
    const el = tagsRef.current
    if (!el) return
    const recompute = () => {
      const fullHeight = el.scrollHeight
      // 收起态单行横向滚动，溢出则提供「展开」；展开态铺满整宽，按高度判断能否再展开全部
      const overflowX = el.scrollWidth > el.clientWidth + 2
      setTagOverflow(prev => {
        const next = showExpandControls
          ? { ...prev, needsFull: fullHeight > TAGS_PREVIEW_MAX_HEIGHT + 2 }
          : { ...prev, needsPreview: overflowX }
        return next.needsPreview === prev.needsPreview && next.needsFull === prev.needsFull
          ? prev
          : next
      })
    }
    recompute()
    const observer = new ResizeObserver(recompute)
    observer.observe(el)
    return () => observer.disconnect()
  }, [allTagsKey, showExpandControls, tagExpandLevel])

  // 收起态标签单行排列，鼠标滚轮可横向滚动查看
  useEffect(() => {
    const el = tagsRef.current
    if (!el || showExpandControls) return
    const handleWheel = (event: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth + 1) return
      const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX
      if (!delta) return
      event.preventDefault()
      el.scrollLeft += delta
    }
    el.addEventListener('wheel', handleWheel, { passive: false })
    return () => el.removeEventListener('wheel', handleWheel)
  }, [showExpandControls, allTagsKey])

  useEffect(() => {
    setTagExpandLevel('collapsed')
  }, [allTagsKey])

  // 循环切换重要等级：全部 → 重要 → 不重要
  const handlePriorityCycle = () => {
    const idx = priorityCycle.findIndex((p) => p.value === priorityFilter)
    setPriorityFilter(priorityCycle[(idx + 1) % priorityCycle.length].value)
  }

  // 切换组内时间顺序：倒序（最新在前） ↔ 顺序（最早在前）
  const handleSortOrderToggle = () => {
    setSortOrder(sortOrder === 'desc' ? 'asc' : 'desc')
  }

  const priorityCurrent = priorityCycle.find((p) => p.value === priorityFilter) ?? priorityCycle[0]
  const sortLabel = sortOrder === 'desc' ? '倒序（最新在前）' : '顺序（最早在前）'

  const tagContainerMaxHeight =
    tagExpandLevel === 'full'
      ? undefined
      : tagExpandLevel === 'preview'
        ? TAGS_PREVIEW_MAX_HEIGHT
        : TAGS_COLLAPSED_MAX_HEIGHT

  return (
    <div className="px-3 py-1.5 border-b border-slate-100 min-h-[38px]">
      <div className={showExpandControls ? '' : 'flex items-center gap-1'}>
        {/* 标签筛选：收起态单行横向滚动，展开态多行铺满整行 */}
        <div
          ref={tagsRef}
          className={
            showExpandControls
              ? 'overflow-hidden'
              : 'tag-strip flex-1 min-w-0 overflow-x-auto overflow-y-hidden whitespace-nowrap'
          }
          style={{ maxHeight: tagContainerMaxHeight, lineHeight: `${TAGS_LINE_HEIGHT}px` }}
        >
          {visibleTags.length > 0 && visibleTags.map(tag => (
            <button
              type="button"
              key={tag}
              onClick={() => setTagFilter(tagFilter === tag ? null : tag)}
              aria-pressed={tagFilter === tag}
              title={tagFilter === tag ? `取消筛选 #${tag}` : `筛选 #${tag}`}
              className={`${tagButtonBase} ${
                tagFilter === tag
                  ? 'bg-violet-50 text-violet-600 border-violet-200'
                  : 'border-transparent text-slate-400 hover:text-slate-600 hover:bg-slate-100'
              }`}
            >
              #{tag}
            </button>
          ))}
        </div>

        {/* 优先级筛选 + 展开控制：收起态固定在行尾，展开态独占标签下方一行 */}
        <div
          className={
            showExpandControls
              ? 'mt-1 flex items-center justify-end gap-1'
              : 'flex shrink-0 items-center gap-1'
          }
        >
        {/* 今日待办筛选（会话态，不持久化） */}
        <button
          type="button"
          onClick={() => setTodayFilter(!todayFilter)}
          title={todayFilter ? '显示全部待办' : '只看今日待办'}
          aria-label={todayFilter ? '显示全部待办' : '只看今日待办'}
          aria-pressed={todayFilter}
          className={`flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded transition-colors cursor-pointer hover:bg-slate-100 ${
            todayFilter ? 'text-amber-500' : 'text-slate-400'
          }`}
        >
          <svg className="h-4 w-4" viewBox="0 0 24 24" fill={todayFilter ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M6 18l-1.4 1.4M19.4 4.6L18 6" />
          </svg>
        </button>

        {/* 重要等级循环切换 */}
        <button
          type="button"
          onClick={handlePriorityCycle}
          title={`重要等级：${priorityCurrent.label}`}
          aria-label={`重要等级筛选：${priorityCurrent.label}`}
          aria-haspopup="true"
          className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded transition-colors cursor-pointer hover:bg-slate-100"
        >
          <PriorityBarsIcon filter={priorityFilter} />
        </button>

        {/* 组内时间排序切换：倒序（最新在前） ↔ 顺序（最早在前） */}
        <button
          type="button"
          onClick={handleSortOrderToggle}
          title={`排序：${sortLabel}`}
          aria-label={`列表排序：${sortLabel}`}
          aria-pressed={sortOrder === 'asc'}
          className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded transition-colors cursor-pointer hover:bg-slate-100"
        >
          <SortOrderIcon order={sortOrder} />
        </button>

        {!showExpandControls && tagOverflow.needsPreview && (
          <button
            type="button"
            onClick={() => setTagExpandLevel('preview')}
            className="shrink-0 px-1.5 py-0.5 text-[11px] text-slate-400 hover:text-slate-600 cursor-pointer"
            aria-expanded={false}
          >
            展开
          </button>
        )}

        {showExpandControls && (
          <div className="flex items-center gap-1 shrink-0">
            {tagExpandLevel === 'preview' && tagOverflow.needsFull && (
              <button
                type="button"
                onClick={() => setTagExpandLevel('full')}
                className="px-1.5 py-0.5 text-[11px] text-slate-400 hover:text-slate-600 cursor-pointer"
                aria-expanded={false}
              >
                展开全部
              </button>
            )}
            <button
              type="button"
              onClick={() => setTagExpandLevel('collapsed')}
              className="px-1.5 py-0.5 text-[11px] text-slate-400 hover:text-slate-600 cursor-pointer"
              aria-expanded={tagExpandLevel === 'full'}
            >
              收起
            </button>
          </div>
        )}
        </div>
      </div>
    </div>
  )
}

export default FilterBar
