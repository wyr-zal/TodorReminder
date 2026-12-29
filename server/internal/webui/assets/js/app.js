import { api, ApiError, onUnauthorized } from './api.js';
import {
  escapeHtml,
  formatReminderTime,
  fromDatetimeLocalValue,
  isMarkedToday,
  localToday,
  matchesQuery,
  parseTags,
  reminderPresets,
  sortMemos,
  statusCounts,
  summary,
  tidyContent,
  toDatetimeLocalValue,
  topTags
} from './util.js';
import { attachmentsEditor, composerHTML, detailHTML, listHTML, trashHTML } from './views.js';
import { setupNotebook, tagButton, toggleExpand } from './notebook.js';

const $ = (selector) => document.querySelector(selector);

const PAGE_SIZE = 80;
const DRAFT_KEY = 'fm-web-drafts';
const DRAFT_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const DRAFT_DEBOUNCE_MS = 300;
const FIRED_KEY = 'fm-web-reminders-fired';
const REMINDER_CHECK_MS = 30_000;
const FIRED_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const state = {
  authenticated: false,
  memos: [],
  deleted: [],
  status: readPref('fm-web-status', 'all'),
  tag: '',
  todayOnly: false,
  query: '',
  sort: readPref('fm-web-sort', 'desc'),
  limit: PAGE_SIZE,
  metaLoaded: false,
  localAttachmentDir: ''
};

let draft = null;
let draftSaveTimer = 0;
let refreshSeq = 0;
let toastTimer = 0;
let reminderTimer = 0;
let lastRefreshAt = 0;
// 切回前台时的最小刷新间隔：避免来回切标签页就重复拉取整份列表。
const FOREGROUND_REFRESH_GAP_MS = 30_000;

const el = {
  boot: $('#boot'),
  login: $('#login'),
  loginForm: $('#login-form'),
  loginError: $('#login-error'),
  loginNote: $('#login-note'),
  loginSubmit: $('#login-submit'),
  password: $('#password'),
  app: $('#app'),
  list: $('#list'),
  empty: $('#empty'),
  emptyTitle: $('#empty-title'),
  emptySub: $('#empty-sub'),
  statusChips: $('#status-chips'),
  tagChips: $('#tag-chips'),
  search: $('#search'),
  sortLabel: $('#sort-label'),
  sync: $('#sync-status'),
  syncText: $('#sync-text'),
  sheet: $('#sheet'),
  backdrop: $('#backdrop'),
  viewer: $('#viewer'),
  viewerImg: $('#viewer-img'),
  toast: $('#toast')
};

const notebook = setupNotebook(state, detailHTML);

function readPref(key, fallback) {
  try {
    return localStorage.getItem(key) || fallback;
  } catch (_) {
    return fallback;
  }
}

function writePref(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch (_) {
    /* storage may be disabled in private mode */
  }
}

function hideApp(showLogin) {
  el.boot.classList.add('hidden');
  el.app.classList.add('hidden');
  el.login.classList.toggle('hidden', !showLogin);
}

function showLogin(message, options = {}) {
  state.authenticated = false;
  if (draft) {
    flushDraftTimer();
    persistDraftNow();
  }
  closeSheet();
  if (options.clearDrafts) writeJsonMap(DRAFT_KEY, {});
  hideApp(true);
  el.loginError.textContent = message || '';
  el.loginError.classList.toggle('hidden', !message);
  el.loginNote.classList.add('hidden');
  setTimeout(() => el.password.focus(), 60);
}

async function enterApp() {
  state.authenticated = true;
  el.login.classList.add('hidden');
  el.boot.classList.add('hidden');
  el.app.classList.remove('hidden');
  el.sortLabel.textContent = state.sort === 'asc' ? '最早' : '最新';
  pruneDrafts();
  scheduleReminderCheck(1500);
  scheduleDayTick();
  await refresh();
}

function setSync(kind, text) {
  el.sync.classList.toggle('busy', kind === 'busy');
  el.sync.classList.toggle('offline', kind === 'offline');
  el.syncText.textContent = text;
}

function toast(message, kind = 'info') {
  el.toast.textContent = message;
  el.toast.classList.toggle('error', kind === 'error');
  el.toast.classList.toggle('remind', kind === 'remind');
  el.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  const duration = kind === 'error' ? 3800 : kind === 'remind' ? 8000 : 2400;
  toastTimer = setTimeout(() => el.toast.classList.add('hidden'), duration);
}

async function refresh(options = {}) {
  if (!state.authenticated) return;
  const seq = ++refreshSeq;
  if (!options.silent) setSync('busy', '同步中…');
  try {
    if (!state.metaLoaded) {
      await api.meta();
      state.metaLoaded = true;
    }
    const memos = await api.listMemos(false);
    if (seq !== refreshSeq) return;
    state.memos = sortMemos(memos, state.sort);
    render();
    checkReminders();
    lastRefreshAt = Date.now();
    const now = new Date();
    setSync('ok', `已同步 ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return;
    if (seq !== refreshSeq) return;
    setSync('offline', '同步失败');
    if (!options.silent) toast(err.message || '同步失败', 'error');
  }
}

function joinedPath(dir, name) {
  const root = String(dir || '').replace(/[\\/]+$/, '');
  return root ? `${root}\\${name}` : name;
}

// 与桌面端「复制整条待办」一致：正文 + 末尾标签行 + 图片路径段落，路径带引号方便直接喂 CLI。
function memoCopyText(memo) {
  const body = String(memo.content ?? '').trim();
  const tags = [...new Set((memo.tags || []).map((tag) => String(tag).trim()).filter(Boolean))];
  const tagText = tags.map((tag) => `#${tag}`).join(' ');
  const text = [body, tagText].filter(Boolean).join('\n');
  const ids = memo.attachmentIds || [];
  if (!ids.length) return text;
  const paths = ids.map((id) => `"${joinedPath(state.localAttachmentDir, `cloud-${id}.png`)}"`);
  return [text, ['图片路径:', ...paths].join('\n')].filter(Boolean).join('\n\n');
}

async function writeClipboard(text) {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(area);
  if (!ok) throw new Error('copy failed');
}

async function copyMemo(memo) {
  try {
    await writeClipboard(memoCopyText(memo));
    toast(memo.attachmentIds?.length ? '已复制正文与图片路径' : '已复制');
  } catch (err) {
    toast('复制失败，请检查浏览器剪贴板权限', 'error');
  }
}

async function copyPath(path) {
  try {
    await writeClipboard(String(path || ''));
    toast('已复制路径');
  } catch (err) {
    toast('复制失败，请检查浏览器剪贴板权限', 'error');
  }
}

function filteredMemos() {
  let list = state.memos.filter((memo) => matchesQuery(memo, state.query));
  if (state.tag) list = list.filter((memo) => (memo.tags || []).includes(state.tag));
  if (state.todayOnly) list = list.filter((memo) => isMarkedToday(memo.todayOn));
  return list;
}

function render() {
  const base = filteredMemos();
  const counts = statusCounts(base);
  const { html, count, shown } = listHTML(base, {
    query: state.query,
    status: state.status,
    tag: state.tag,
    limit: state.limit
  });
  el.list.innerHTML = html;
  if (shown < count) {
    el.list.insertAdjacentHTML(
      'beforeend',
      `<button class="load-more" type="button" data-action="load-more">显示更多（还有 ${count - shown} 条）</button>`
    );
  }
  el.empty.classList.toggle('hidden', count > 0);

  if (!count) {
    if (state.query) {
      el.emptyTitle.textContent = '没有找到匹配的待办';
      el.emptySub.textContent = '换个关键词，或点标签清除筛选';
    } else if (state.tag) {
      el.emptyTitle.textContent = `#${state.tag} 下暂无待办`;
      el.emptySub.textContent = '点上方标签可取消筛选';
    } else if (state.todayOnly) {
      el.emptyTitle.textContent = '今天还没有待办';
      el.emptySub.textContent = '点待办行上的太阳按钮，把今天要做的事加进来';
    } else if (state.status !== 'all') {
      el.emptyTitle.textContent = '当前状态下暂无待办';
      el.emptySub.textContent = '切换上方状态看看';
    } else {
      el.emptyTitle.textContent = '还没有待办';
      el.emptySub.textContent = '点击 + 新建待办';
    }
  }

  const todayCount = state.memos.filter(
    (memo) => matchesQuery(memo, state.query) && (!state.tag || (memo.tags || []).includes(state.tag)) && isMarkedToday(memo.todayOn)
  ).length;
  for (const chip of el.statusChips.querySelectorAll('.chip')) {
    if (chip.dataset.today) {
      chip.setAttribute('aria-pressed', String(state.todayOnly));
      const todayBadge = chip.querySelector('b');
      if (todayBadge) todayBadge.textContent = String(todayCount);
      continue;
    }
    const key = chip.dataset.status;
    chip.setAttribute('aria-pressed', String(state.status === key));
    const badge = chip.querySelector('b');
    if (badge) badge.textContent = String(counts[key] ?? 0);
  }

  const tags = topTags(state.memos.filter((memo) => matchesQuery(memo, state.query)));
  if (state.tag && !tags.includes(state.tag)) tags.unshift(state.tag);
  el.tagChips.innerHTML = tags.map((tag) => tagButton(tag, state.tag === tag)).join('');
  notebook.update();
}

/* ---------------- sheet ---------------- */

/* 编辑草稿：输入时防抖暂存到 localStorage，误触遮罩/X/Esc 关闭后可恢复。 */

function readJsonMap(key) {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

function writeJsonMap(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (_) {
    /* storage may be disabled or full */
  }
}

function draftKey(memo) {
  return memo ? memo.id : 'new';
}

function pruneDrafts() {
  const drafts = readJsonMap(DRAFT_KEY);
  const now = Date.now();
  let changed = false;
  for (const [key, entry] of Object.entries(drafts)) {
    if (!entry || typeof entry.savedAt !== 'number' || now - entry.savedAt > DRAFT_TTL_MS) {
      delete drafts[key];
      changed = true;
    }
  }
  if (changed) writeJsonMap(DRAFT_KEY, drafts);
}

function storedDraft(key) {
  const entry = readJsonMap(DRAFT_KEY)[key];
  if (!entry || typeof entry.savedAt !== 'number' || Date.now() - entry.savedAt > DRAFT_TTL_MS) return null;
  return entry;
}

function removeStoredDraft(key) {
  const drafts = readJsonMap(DRAFT_KEY);
  if (Object.prototype.hasOwnProperty.call(drafts, key)) {
    delete drafts[key];
    writeJsonMap(DRAFT_KEY, drafts);
  }
}

function draftSnapshot(source) {
  return JSON.stringify({
    content: source.content,
    tags: source.tags,
    priority: source.priority,
    status: source.status,
    attachments: (source.attachments || []).filter((item) => item && item.id && !item.uploading).map((item) => item.id),
    pinned: Boolean(source.pinned),
    remindAt: source.remindAt || ''
  });
}

function isDraftDirty() {
  return Boolean(draft) && draftSnapshot(draft) !== draft.baseline;
}

function persistDraftNow() {
  if (!draft) return;
  const key = draftKey(draft.memo);
  if (!isDraftDirty()) {
    removeStoredDraft(key);
    return;
  }
  const drafts = readJsonMap(DRAFT_KEY);
  drafts[key] = {
    content: draft.content,
    tags: draft.tags,
    priority: draft.priority,
    status: draft.status,
    attachments: draft.attachments.filter((item) => item && item.id && !item.uploading).map((item) => ({ id: item.id })),
    pinned: Boolean(draft.pinned),
    remindAt: draft.remindAt || '',
    savedAt: Date.now()
  };
  writeJsonMap(DRAFT_KEY, drafts);
}

function scheduleDraftSave() {
  if (draftSaveTimer) clearTimeout(draftSaveTimer);
  draftSaveTimer = setTimeout(() => {
    draftSaveTimer = 0;
    persistDraftNow();
  }, DRAFT_DEBOUNCE_MS);
}

function flushDraftTimer() {
  if (draftSaveTimer) {
    clearTimeout(draftSaveTimer);
    draftSaveTimer = 0;
  }
}

function openSheet(html) {
  el.sheet.innerHTML = html;
  el.sheet.classList.remove('hidden');
  el.backdrop.classList.remove('hidden');
  document.body.classList.add('sheet-open');
}

function closeSheet() {
  flushDraftTimer();
  el.sheet.classList.add('hidden');
  el.sheet.innerHTML = '';
  el.backdrop.classList.add('hidden');
  document.body.classList.remove('sheet-open');
  draft = null;
}

// 遮罩、X、Esc：有改动则暂存草稿并提示；显式「取消」才丢弃草稿。
function stashDraftAndClose() {
  if (draft) {
    flushDraftTimer();
    const dirty = isDraftDirty();
    const key = draftKey(draft.memo);
    if (dirty) {
      persistDraftNow();
      closeSheet();
      toast('草稿已暂存，下次打开可继续');
      return;
    }
    removeStoredDraft(key);
  }
  closeSheet();
}

function cancelComposer() {
  if (draft) {
    flushDraftTimer();
    removeStoredDraft(draftKey(draft.memo));
  }
  closeSheet();
}

function openConfirm({ title, message, confirmLabel = '确定' }) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'confirm-wrap';
    wrap.innerHTML = `<div class="confirm-card" role="dialog" aria-modal="true">
      <h3>${escapeHtml(title)}</h3>
      <p>${escapeHtml(message)}</p>
      <div class="confirm-actions">
        <button class="btn ghost" type="button" data-answer="no">取消</button>
        <button class="btn danger" type="button" data-answer="yes">${escapeHtml(confirmLabel)}</button>
      </div>
    </div>`;
    const finish = (answer) => {
      wrap.remove();
      resolve(answer);
    };
    wrap.addEventListener('click', (event) => {
      if (event.target === wrap) return finish(false);
      const button = event.target.closest('[data-answer]');
      if (button) finish(button.dataset.answer === 'yes');
    });
    document.body.appendChild(wrap);
  });
}

function baseDraft(memo) {
  return {
    memo: memo || null,
    content: memo ? memo.content : '',
    tags: memo ? (memo.tags || []).join(' ') : '',
    priority: memo ? memo.priority : 'unimportant',
    status: memo ? memo.status : 'not_started',
    attachments: memo ? (memo.attachmentIds || []).map((id) => ({ id, uploading: false })) : [],
    pinned: memo ? Boolean(memo.pinned) : false,
    remindAt: memo ? (memo.remindAt || '') : ''
  };
}

function restoreDraft(base, stored) {
  return {
    ...base,
    content: typeof stored.content === 'string' ? stored.content : base.content,
    tags: typeof stored.tags === 'string' ? stored.tags : base.tags,
    priority: stored.priority === 'important' ? 'important' : 'unimportant',
    status: ['not_started', 'in_progress', 'completed'].includes(stored.status) ? stored.status : base.status,
    attachments: Array.isArray(stored.attachments)
      ? stored.attachments.filter((item) => item && item.id).map((item) => ({ id: item.id, uploading: false }))
      : base.attachments,
    pinned: Boolean(stored.pinned),
    remindAt: typeof stored.remindAt === 'string' ? stored.remindAt : ''
  };
}

function openComposer(memo, options = {}) {
  const base = baseDraft(memo);
  const baseline = draftSnapshot(base);
  draft = { ...base, baseline, restored: false };
  const stored = options.ignoreStored ? null : storedDraft(draftKey(memo));
  if (stored) {
    const restored = { ...restoreDraft(base, stored), baseline, restored: true };
    if (draftSnapshot(restored) !== baseline) {
      draft = restored;
    } else {
      removeStoredDraft(draftKey(memo));
    }
  }
  openSheet(composerHTML(draft));
  const textarea = $('#compose-content');
  const tagsInput = $('#compose-tags');
  const autoGrow = () => {
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(textarea.scrollHeight, window.innerHeight * 0.42)}px`;
  };
  textarea.addEventListener('input', () => {
    draft.content = textarea.value;
    autoGrow();
    scheduleDraftSave();
  });
  tagsInput.addEventListener('input', () => {
    draft.tags = tagsInput.value;
    scheduleDraftSave();
  });
  autoGrow();
  if (!memo) setTimeout(() => textarea.focus(), 80);
}

function updatePinUI() {
  const button = $('#toggle-pin');
  if (!button || !draft) return;
  const pinned = Boolean(draft.pinned);
  button.setAttribute('aria-pressed', String(pinned));
  button.classList.toggle('on', pinned);
  const label = button.querySelector('.switch-label');
  if (label) label.textContent = pinned ? '已置顶，排在列表最前' : '置顶到列表最前';
  scheduleDraftSave();
}

function setDraftReminder(iso) {
  if (!draft) return;
  draft.remindAt = iso || '';
  const input = $('#compose-remind');
  if (input) input.value = toDatetimeLocalValue(draft.remindAt);
  const hint = $('#remind-hint');
  if (hint) hint.textContent = draft.remindAt ? `已设：${formatReminderTime(draft.remindAt)}` : '到时间后，页面打开时会在应用内提醒';
  const clearButton = $('#clear-remind');
  if (clearButton) clearButton.classList.toggle('hidden', !draft.remindAt);
  if (draft.remindAt) requestNotifyPermission();
  scheduleDraftSave();
}

function discardRestoredDraft() {
  if (!draft) return;
  const memo = draft.memo;
  flushDraftTimer();
  removeStoredDraft(draftKey(memo));
  openComposer(memo, { ignoreStored: true });
  toast('已清除草稿');
}

async function openTrash() {
  openSheet(`<div class="sheet-head"><h2>回收站</h2>
    <button class="icon-btn" type="button" data-action="close-sheet" aria-label="关闭"><svg><use href="#i-close"/></svg></button>
  </div><div class="sheet-body"><p class="sheet-note">正在读取…</p></div>`);
  try {
    const memos = await api.listMemos(true);
    state.deleted = memos.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    el.sheet.innerHTML = trashHTML(state.deleted);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return;
    el.sheet.innerHTML = trashHTML([]);
    toast(err.message || '读取回收站失败', 'error');
  }
}

/* ---------------- mutations ---------------- */

function invalidateRefresh() {
  refreshSeq += 1;
}

function applyReceipt(id, receipt, patch) {
  invalidateRefresh();
  const memo = state.memos.find((item) => item.id === id);
  if (!memo) return;
  if (patch) Object.assign(memo, patch);
  memo.version = receipt.appliedVersion;
  memo.updatedAt = receipt.updatedAt;
  memo.completedAt = receipt.completedAt ?? null;
  memo.deleted = receipt.deleted;
  if (receipt.deleted) {
    state.memos = state.memos.filter((item) => item.id !== id);
  }
  state.memos = sortMemos(state.memos, state.sort);
  render();
}

async function patchMemo(memo, patch, successText, localPatch) {
  try {
    const receipt = await api.patchMemo(memo.id, { baseVersion: memo.version, ...patch });
    applyReceipt(memo.id, receipt, localPatch || patch);
    if (successText) toast(successText);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return;
    if (err.status === 409) {
      toast('该待办已在其他设备更新，正在刷新…', 'error');
      await refresh({ silent: true });
      return;
    }
    toast(err.message || '保存失败', 'error');
  }
}

async function cycleStatus(memo) {
  const next = { not_started: 'in_progress', in_progress: 'completed', completed: 'not_started' }[memo.status];
  await patchMemo(memo, { status: next }, next === 'completed' ? '已完成' : next === 'in_progress' ? '进行中' : '已重置');
}

async function togglePriority(memo) {
  const next = memo.priority === 'important' ? 'unimportant' : 'important';
  await patchMemo(memo, { priority: next }, next === 'important' ? '已标为重要' : '已取消重要');
}

async function toggleToday(memo) {
  const marked = isMarkedToday(memo.todayOn);
  const next = marked ? '' : localToday();
  await patchMemo(memo, { todayOn: next }, marked ? '已移出今日待办' : '已加入今日待办', { todayOn: next || null });
}

async function removeMemo(memo) {
  const ok = await openConfirm({
    title: '删除这条待办？',
    message: '会先放进回收站，之后仍可恢复。',
    confirmLabel: '删除'
  });
  if (!ok) return;
  try {
    await api.deleteMemo(memo.id, memo.version, false);
    invalidateRefresh();
    state.memos = state.memos.filter((item) => item.id !== memo.id);
    render();
    toast('已移入回收站');
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return;
    if (err.status === 409) {
      toast('该待办已在其他设备更新，正在刷新…', 'error');
      await refresh({ silent: true });
      return;
    }
    toast(err.message || '删除失败', 'error');
  }
}

async function restoreMemo(memo) {
  try {
    await api.patchMemo(memo.id, { baseVersion: memo.version, deleted: false });
    invalidateRefresh();
    toast('已恢复');
    await refresh({ silent: true });
    await openTrash();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return;
    toast(err.message || '恢复失败', 'error');
  }
}

async function purgeMemo(memo) {
  const ok = await openConfirm({
    title: '彻底删除？',
    message: '删除后无法恢复，也不能再同步回桌面端。',
    confirmLabel: '彻底删除'
  });
  if (!ok) return;
  try {
    await api.deleteMemo(memo.id, memo.version, true);
    invalidateRefresh();
    toast('已彻底删除');
    await openTrash();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return;
    toast(err.message || '删除失败', 'error');
  }
}

/* ---------------- composer actions ---------------- */

function renderAttachments() {
  const row = document.getElementById('attach-row');
  if (!row || !draft) return;
  row.outerHTML = attachmentsEditor(draft.attachments);
}

async function addFiles(files) {
  if (!draft || !files || !files.length) return;
  for (const file of files) {
    if (!file.type.startsWith('image/')) {
      toast('只能添加图片文件', 'error');
      continue;
    }
    const entry = { id: null, uploading: true };
    draft.attachments.push(entry);
    renderAttachments();
    try {
      const attachment = await api.uploadAttachment(file);
      entry.id = attachment.id;
      entry.uploading = false;
    } catch (err) {
      const index = draft.attachments.indexOf(entry);
      if (index >= 0) draft.attachments.splice(index, 1);
      toast(err.message || '图片上传失败', 'error');
    }
    renderAttachments();
    scheduleDraftSave();
  }
}

async function saveDraft() {
  if (!draft) return;
  if (draft.attachments.some((item) => item.uploading)) {
    toast('图片还在上传，请稍候', 'error');
    return;
  }
  const content = tidyContent(draft.content);
  const attachmentIds = draft.attachments.map((item) => item.id).filter(Boolean);
  if (!content && !attachmentIds.length) {
    toast('请先写点内容或添加图片', 'error');
    return;
  }
  const tags = parseTags(draft.tags);
  const button = $('#compose-save');
  if (button) {
    button.disabled = true;
    button.textContent = '保存中…';
  }
  try {
    const remindAt = draft.remindAt || '';
    const pinned = Boolean(draft.pinned);
    if (draft.memo) {
      const patch = {
        content,
        priority: draft.priority,
        status: draft.status,
        attachmentIds,
        tags: tags.length ? tags : ['TODO'],
        pinned,
        remindAt
      };
      const receipt = await api.patchMemo(draft.memo.id, { baseVersion: draft.memo.version, ...patch });
      removeStoredDraft(draftKey(draft.memo));
      applyReceipt(draft.memo.id, receipt, { ...patch, remindAt: remindAt || null });
      closeSheet();
      toast('已保存');
      refresh({ silent: true });
    } else {
      const payload = { content, priority: draft.priority, status: draft.status, attachmentIds, pinned, remindAt };
      if (tags.length) payload.tags = tags;
      await api.createMemo(payload);
      removeStoredDraft('new');
      invalidateRefresh();
      closeSheet();
      toast('已添加');
      await refresh({ silent: true });
    }
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return;
    if (err.status === 409 && draft && draft.memo) {
      toast('该待办已在其他设备更新，正在同步最新版本…', 'error');
      await refresh({ silent: true });
      const fresh = state.memos.find((item) => item.id === draft.memo.id);
      if (!fresh) {
        closeSheet();
        toast('这条待办已被删除', 'error');
        return;
      }
      draft.memo = fresh;
      if (button) {
        button.disabled = false;
        button.textContent = '保存';
      }
      toast('已载入最新版本，请再点一次保存');
      return;
    }
    toast(err.message || '保存失败', 'error');
    if (button) {
      button.disabled = false;
      button.textContent = '保存';
    }
  }
}

/* ---------------- reminders ---------------- */

function requestNotifyPermission() {
  if (typeof Notification === 'undefined') return;
  if (Notification.permission !== 'default') return;
  try {
    const result = Notification.requestPermission();
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch (_) {
    /* 旧浏览器回调式实现不支持时忽略 */
  }
}

function reminderKey(memo) {
  return `${memo.id}|${memo.remindAt}`;
}

function reminderText(memo) {
  const text = String(memo.content || '').trim().replace(/\s+/g, ' ');
  if (!text) return '有一条待办到时间了';
  return text.length > 60 ? `${text.slice(0, 60)}…` : text;
}

function notifyReminders(due) {
  if (!due.length) return;
  const first = reminderText(due[0]);
  const message = due.length > 1 ? `${first}（另有 ${due.length - 1} 条）` : first;
  toast(`⏰ 提醒：${message}`, 'remind');
}

function showSystemNotification(memo) {
  try {
    const notice = new Notification('专注备忘提醒', { body: reminderText(memo), tag: reminderKey(memo) });
    notice.onclick = () => {
      window.focus();
      notice.close();
    };
    return true;
  } catch (_) {
    // Android Chrome 等不允许页面直接构造 Notification（需 Service Worker），视为不可用
    return false;
  }
}

function checkReminders() {
  if (!state.authenticated) return;
  const now = Date.now();
  const fired = readJsonMap(FIRED_KEY);
  const due = [];
  for (const memo of state.memos) {
    if (!memo.remindAt || memo.status === 'completed' || memo.deleted) continue;
    const at = Date.parse(memo.remindAt);
    if (!Number.isFinite(at) || at > now) continue;
    if (fired[reminderKey(memo)]) continue;
    due.push(memo);
  }
  if (!due.length) return;
  const visible = document.visibilityState === 'visible';
  const notified = [];
  if (visible) {
    notified.push(...due);
    notifyReminders(due);
  } else if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    for (const memo of due) {
      if (showSystemNotification(memo)) notified.push(memo);
    }
  }
  // 页面在后台且无法弹系统通知时不记为已提醒，等回到前台再提示。
  if (!notified.length) return;
  for (const memo of notified) fired[reminderKey(memo)] = now;
  for (const [key, at] of Object.entries(fired)) {
    if (typeof at !== 'number' || now - at > FIRED_TTL_MS) delete fired[key];
  }
  writeJsonMap(FIRED_KEY, fired);
  render();
}

// 用链式 setTimeout 定时检查本地到期提醒（不发网络请求），只在页面打开期间生效。
function scheduleReminderCheck(delay = REMINDER_CHECK_MS) {
  clearTimeout(reminderTimer);
  reminderTimer = setTimeout(() => {
    try {
      checkReminders();
    } catch (err) {
      console.error(err);
    } finally {
      // 即使本次检查抛异常也继续预约下一次，避免后续提醒全部失效
      scheduleReminderCheck();
    }
  }, delay);
}

let dayTimer = 0;

// 到本地零点重绘一次，让「今日」标记与筛选跨天自动失效。
function scheduleDayTick() {
  clearTimeout(dayTimer);
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1, 0);
  dayTimer = setTimeout(() => {
    render();
    scheduleDayTick();
  }, Math.max(1000, next.getTime() - now.getTime()));
}

/* ---------------- events ---------------- */

function bindEvents() {
  el.loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const password = el.password.value;
    if (!password) {
      el.loginError.textContent = '请输入访问口令。';
      el.loginError.classList.remove('hidden');
      return;
    }
    el.loginSubmit.disabled = true;
    el.loginSubmit.textContent = '验证中…';
    el.loginError.classList.add('hidden');
    try {
      await api.login(password);
      el.password.value = '';
      await enterApp();
    } catch (err) {
      el.loginError.textContent = err.message || '登录失败';
      el.loginError.classList.remove('hidden');
    } finally {
      el.loginSubmit.disabled = false;
      el.loginSubmit.textContent = '进入';
    }
  });

  el.statusChips.addEventListener('click', (event) => {
    const chip = event.target.closest('.chip');
    if (!chip) return;
    if (chip.dataset.today) {
      state.todayOnly = !state.todayOnly;
      state.limit = PAGE_SIZE;
      render();
      return;
    }
    state.status = chip.dataset.status;
    state.limit = PAGE_SIZE;
    writePref('fm-web-status', state.status);
    render();
  });

  el.tagChips.addEventListener('click', (event) => {
    const chip = event.target.closest('.chip');
    if (!chip) return;
    state.tag = state.tag === chip.dataset.tag ? '' : chip.dataset.tag;
    state.limit = PAGE_SIZE;
    render();
  });

  el.search.addEventListener('input', () => {
    state.query = el.search.value;
    state.limit = PAGE_SIZE;
    render();
  });

  $('#btn-sort').addEventListener('click', () => {
    state.sort = state.sort === 'desc' ? 'asc' : 'desc';
    state.limit = PAGE_SIZE;
    writePref('fm-web-sort', state.sort);
    el.sortLabel.textContent = state.sort === 'asc' ? '最早' : '最新';
    state.memos = sortMemos(state.memos, state.sort);
    render();
  });

  $('#btn-new').addEventListener('click', () => openComposer(null));
  $('#btn-trash').addEventListener('click', openTrash);
  $('#btn-logout').addEventListener('click', async () => {
    try {
      await api.logout();
    } catch (_) {
      /* ignore, still show login */
    }
    state.metaLoaded = false;
    showLogin('已退出登录。', { clearDrafts: true });
  });
  el.sync.addEventListener('click', () => refresh());

  el.app.addEventListener('click', async (event) => {
    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) return;
    if (actionEl.dataset.action === 'load-more') {
      state.limit += PAGE_SIZE;
      render();
      return;
    }
    const card = event.target.closest('.note-row, .reader');
    if (!card) return;
    const memo = state.memos.find((item) => item.id === card.dataset.id);
    if (!memo) return;
    switch (actionEl.dataset.action) {
      case 'open-link':
        // 正文里的网址：交给浏览器在新标签页打开，不触发编辑。
        break;
      case 'copy-path':
        await copyPath(actionEl.dataset.path);
        break;
      case 'today':
        await toggleToday(memo);
        break;
      case 'copy':
        await copyMemo(memo);
        break;
      case 'cycle':
        await cycleStatus(memo);
        break;
      case 'edit':
        openComposer(memo);
        break;
      case 'priority':
        await togglePriority(memo);
        break;
      case 'delete':
        await removeMemo(memo);
        break;
      case 'tag':
        state.tag = state.tag === actionEl.dataset.tag ? '' : actionEl.dataset.tag;
        state.limit = PAGE_SIZE;
        render();
        notebook.back();
        break;
      case 'expand':
        toggleExpand(memo.id);
        break;
      case 'select':
        notebook.select(memo, true);
        break;
      case 'preview':
        el.viewerImg.src = actionEl.dataset.src;
        el.viewer.classList.remove('hidden');
        break;
      default:
        break;
    }
  });

  el.sheet.addEventListener('click', async (event) => {
    const actionEl = event.target.closest('[data-action]');
    const segment = event.target.closest('.segmented button');
    if (segment) {
      const group = segment.closest('.segmented').dataset.group;
      if (draft && (group === 'priority' || group === 'status')) {
        draft[group] = segment.dataset.value;
        for (const button of segment.closest('.segmented').querySelectorAll('button')) {
          button.setAttribute('aria-pressed', String(button === segment));
        }
        scheduleDraftSave();
      }
      return;
    }
    if (!actionEl) return;
    switch (actionEl.dataset.action) {
      case 'close-sheet':
        stashDraftAndClose();
        break;
      case 'cancel-compose':
        cancelComposer();
        break;
      case 'discard-draft':
        discardRestoredDraft();
        break;
      case 'toggle-pin':
        if (draft) {
          draft.pinned = !draft.pinned;
          updatePinUI();
        }
        break;
      case 'remind-preset':
        setDraftReminder(actionEl.dataset.iso || '');
        break;
      case 'clear-remind':
        setDraftReminder('');
        break;
      case 'save':
        await saveDraft();
        break;
      case 'add-attachment': {
        const input = document.getElementById('attach-input');
        if (input) input.click();
        break;
      }
      case 'remove-attachment': {
        const holder = actionEl.closest('.attach');
        const index = Number(holder.dataset.index);
        if (draft && draft.attachments[index]) {
          if (draft.attachments[index].uploading) {
            toast('图片正在上传，稍等一下', 'error');
          } else {
            draft.attachments.splice(index, 1);
            renderAttachments();
            scheduleDraftSave();
          }
        }
        break;
      }
      case 'restore': {
        const item = actionEl.closest('.trash-item');
        const memo = state.deleted.find((entry) => entry.id === item.dataset.id);
        if (memo) await restoreMemo(memo);
        break;
      }
      case 'purge': {
        const item = actionEl.closest('.trash-item');
        const memo = state.deleted.find((entry) => entry.id === item.dataset.id);
        if (memo) await purgeMemo(memo);
        break;
      }
      default:
        break;
    }
  });

  el.sheet.addEventListener('change', (event) => {
    if (event.target.id === 'attach-input') {
      addFiles([...event.target.files]);
      event.target.value = '';
    } else if (event.target.id === 'compose-remind') {
      const value = fromDatetimeLocalValue(event.target.value);
      // 与桌面端一致：空值不清除提醒，只有「清除提醒」按钮才会清空；把输入框恢复为当前已设提醒
      if (value) setDraftReminder(value);
      else if (draft && draft.remindAt) event.target.value = toDatetimeLocalValue(draft.remindAt);
    }
  });

  el.backdrop.addEventListener('click', stashDraftAndClose);
  $('#viewer-close').addEventListener('click', () => el.viewer.classList.add('hidden'));
  el.viewer.addEventListener('click', (event) => {
    if (event.target === el.viewer) el.viewer.classList.add('hidden');
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!el.viewer.classList.contains('hidden')) {
      el.viewer.classList.add('hidden');
    } else if (!el.sheet.classList.contains('hidden')) {
      stashDraftAndClose();
    }
  });

  // 只在回到前台时补一次拉取；页面停留期间不再定时轮询，改动由手动点状态条触发。
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !state.authenticated) return;
    render();
    checkReminders();
    if (Date.now() - lastRefreshAt < FOREGROUND_REFRESH_GAP_MS) return;
    refresh({ silent: true });
  });
}

onUnauthorized(() => showLogin('登录已过期，请重新输入口令。'));

async function boot() {
  bindEvents();
  try {
    const session = await api.session();
    if (typeof session.localAttachmentDir === 'string') state.localAttachmentDir = session.localAttachmentDir;
    if (!session.enabled) {
      hideApp(true);
      el.loginError.classList.add('hidden');
      el.loginNote.textContent = session.note || '网页端尚未启用。';
      el.loginNote.classList.remove('hidden');
      el.loginSubmit.disabled = true;
      return;
    }
    if (!session.authenticated) {
      showLogin('');
      return;
    }
    await enterApp();
  } catch (err) {
    hideApp(true);
    el.loginError.textContent = `无法连接服务器：${err.message || '未知错误'}`;
    el.loginError.classList.remove('hidden');
  }
}

boot();
