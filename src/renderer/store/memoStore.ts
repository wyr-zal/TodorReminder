import { create } from 'zustand'
import type { Memo, Priority, MemoStatus, TagSortMode, MemoSortOrder } from '../../shared/types'
import { v4 as uuidv4 } from 'uuid'

const TAG_SORT_KEY = 'memo-tag-sort'
const MEMO_SORT_ORDER_KEY = 'memo-sort-order'
const STATUS_FILTER_KEY = 'memo-status-filter'
const DEFAULT_TAG = 'TODO'

function normalizeTags(tags?: string[]): string[] {
  return tags?.length ? tags : [DEFAULT_TAG]
}

function getSavedTagSort(): TagSortMode {
  const v = localStorage.getItem(TAG_SORT_KEY)
  if (v === 'latest' || v === 'count' || v === 'alpha') return v
  return 'latest'
}

function getSavedSortOrder(): MemoSortOrder {
  const v = localStorage.getItem(MEMO_SORT_ORDER_KEY)
  return v === 'asc' || v === 'desc' ? v : 'desc'
}

function getSavedStatusFilter(): StatusFilter {
  const v = localStorage.getItem(STATUS_FILTER_KEY)
  if (v === 'all' || v === 'not_started' || v === 'in_progress' || v === 'completed') return v
  return 'all'
}

export type StatusFilter = MemoStatus | 'all'

interface MemoState {
  memos: Memo[]
  filter: StatusFilter
  priorityFilter: Priority | 'all'
  tagFilter: string | null
  todayFilter: boolean
  tagSort: TagSortMode
  sortOrder: MemoSortOrder
  isSearchOpen: boolean
  searchQuery: string
  searchFocusTick: number
  isLoading: boolean

  loadMemos: () => Promise<void>
  addMemo: (content: string, priority?: Priority, tags?: string[]) => Promise<void>
  addImageMemo: (content: string, priority: Priority, imageFilenames: string[], tags?: string[]) => Promise<void>
  updateMemo: (id: string, updates: Partial<Memo>, expected?: Memo) => Promise<boolean>
  deleteMemo: (id: string) => Promise<void>
  toggleStatus: (id: string) => void
  setFilter: (filter: StatusFilter) => void
  setPriorityFilter: (priority: Priority | 'all') => void
  setTagFilter: (tag: string | null) => void
  setTodayFilter: (enabled: boolean) => void
  setTagSort: (mode: TagSortMode) => void
  setSortOrder: (order: MemoSortOrder) => void
  openSearch: () => void
  closeSearch: () => void
  setSearchQuery: (query: string) => void
  getAllTags: () => string[]
}

export const useMemoStore = create<MemoState>((set, get) => ({
  memos: [],
  filter: getSavedStatusFilter(),
  priorityFilter: 'all',
  tagFilter: null,
  todayFilter: false,
  tagSort: getSavedTagSort(),
  sortOrder: getSavedSortOrder(),
  isSearchOpen: false,
  searchQuery: '',
  searchFocusTick: 0,
  isLoading: false,

  loadMemos: async () => {
    set({ isLoading: true })
    try {
      const memos = await window.electronAPI.memo.getAll()
      set({ memos, isLoading: false })
    } catch (error) {
      console.error('Failed to load memos:', error)
      set({ isLoading: false })
    }
  },

  addMemo: async (content: string, priority: Priority = 'unimportant', tags: string[] = []) => {
    const now = new Date().toISOString()
    const normalizedTags = normalizeTags(tags)
    const newMemo: Memo = {
      id: uuidv4(),
      content,
      type: 'text',
      priority,
      status: 'not_started',
      attachments: [],
      tags: normalizedTags,
      pinned: false,
      todayOn: null,
      remindAt: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      deviceId: 'desktop',
      deleted: false
    }
    set((state) => ({ memos: [newMemo, ...state.memos] }))
    try {
      await window.electronAPI.memo.add(newMemo)
    } catch (error) {
      console.error('Failed to add memo:', error)
      set((state) => ({ memos: state.memos.filter((m) => m.id !== newMemo.id) }))
    }
  },

  addImageMemo: async (content: string, priority: Priority, imageFilenames: string[], tags: string[] = []) => {
    const now = new Date().toISOString()
    const normalizedTags = normalizeTags(tags)
    const newMemo: Memo = {
      id: uuidv4(),
      content,
      type: 'image',
      priority,
      status: 'not_started',
      attachments: imageFilenames,
      tags: normalizedTags,
      pinned: false,
      todayOn: null,
      remindAt: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      deviceId: 'desktop',
      deleted: false
    }
    set((state) => ({ memos: [newMemo, ...state.memos] }))
    try {
      await window.electronAPI.memo.add(newMemo)
    } catch (error) {
      console.error('Failed to add image memo:', error)
      set((state) => ({ memos: state.memos.filter((m) => m.id !== newMemo.id) }))
    }
  },

  updateMemo: async (id: string, updates: Partial<Memo>, expected?: Memo) => {
    const normalizedUpdates = Object.prototype.hasOwnProperty.call(updates, 'tags')
      ? { ...updates, tags: normalizeTags(updates.tags) }
      : updates
    const oldMemos = get().memos
    set((state) => ({
      memos: state.memos.map((memo) =>
        memo.id === id
          ? { ...memo, ...normalizedUpdates, updatedAt: new Date().toISOString() }
          : memo
      )
    }))
    try {
      const saved = await window.electronAPI.memo.update(id, normalizedUpdates, expected)
      if (!saved) throw new Error('待办不存在或已删除')
      await get().loadMemos()
      return true
    } catch (error) {
      console.error('Failed to update memo:', error)
      if (expected) {
        await get().loadMemos()
        throw error
      }
      set({ memos: oldMemos })
      return false
    }
  },

  deleteMemo: async (id: string) => {
    const oldMemos = get().memos
    set((state) => ({ memos: state.memos.filter((memo) => memo.id !== id) }))
    try {
      await window.electronAPI.memo.delete(id)
    } catch (error) {
      console.error('Failed to delete memo:', error)
      set({ memos: oldMemos })
    }
  },

  toggleStatus: (id: string) => {
    const memo = get().memos.find((m) => m.id === id)
    if (!memo) return
    const nextStatus: Record<MemoStatus, MemoStatus> = {
      not_started: 'in_progress',
      in_progress: 'completed',
      completed: 'not_started'
    }
    const status = nextStatus[memo.status]
    get().updateMemo(id, {
      status,
      completedAt: status === 'completed' ? new Date().toISOString() : null
    })
  },

  setFilter: (filter: StatusFilter) => {
    localStorage.setItem(STATUS_FILTER_KEY, filter)
    set({ filter })
  },

  setPriorityFilter: (priority: Priority | 'all') => set({ priorityFilter: priority }),

  setTagFilter: (tag: string | null) => set({ tagFilter: tag }),

  // 今日筛选为会话态，不持久化，重启回到全部
  setTodayFilter: (enabled: boolean) => set({ todayFilter: enabled }),

  setTagSort: (mode: TagSortMode) => {
    localStorage.setItem(TAG_SORT_KEY, mode)
    set({ tagSort: mode })
  },

  setSortOrder: (sortOrder: MemoSortOrder) => {
    localStorage.setItem(MEMO_SORT_ORDER_KEY, sortOrder)
    set({ sortOrder })
  },

  openSearch: () => {
    set((state) => ({ isSearchOpen: true, searchFocusTick: state.searchFocusTick + 1 }))
  },

  closeSearch: () => {
    set({ isSearchOpen: false, searchQuery: '' })
  },

  setSearchQuery: (searchQuery: string) => {
    set({ searchQuery })
  },

  getAllTags: () => {
    const { memos, tagSort } = get()
    const activeMemos = memos.filter(m => !m.deleted)

    // 收集每个 tag 的信息
    const tagInfo = new Map<string, { count: number; latestUpdatedAt: string }>()

    activeMemos.forEach(memo => {
      const isIncomplete = memo.status !== 'completed'
      ;(memo.tags || []).forEach(tag => {
        const cur = tagInfo.get(tag) || { count: 0, latestUpdatedAt: '' }
        tagInfo.set(tag, {
          count: cur.count + (isIncomplete ? 1 : 0),
          latestUpdatedAt: memo.updatedAt > cur.latestUpdatedAt ? memo.updatedAt : cur.latestUpdatedAt
        })
      })
    })

    // 只保留有未完成任务的标签
    const entries = Array.from(tagInfo.entries()).filter(([, info]) => info.count > 0)

    if (tagSort === 'latest') {
      entries.sort((a, b) => b[1].latestUpdatedAt.localeCompare(a[1].latestUpdatedAt))
    } else if (tagSort === 'count') {
      entries.sort((a, b) => {
        const diff = b[1].count - a[1].count
        return diff !== 0 ? diff : a[0].localeCompare(b[0])
      })
    } else {
      // alpha
      entries.sort((a, b) => a[0].localeCompare(b[0], 'zh-CN'))
    }

    return entries.map(([tag]) => tag)
  }
}))
