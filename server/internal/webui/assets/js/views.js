import {
  escapeHtml,
  formatReminderTime,
  formatTime,
  isMarkedToday,
  linkifyHTML,
  reminderPresets,
  STATUS_LABELS,
  toDatetimeLocalValue
} from './util.js';

import { icon, noteParts, rowHTML, tagButton } from './notebook.js';

const ATTACHMENT_ROOT = '/web/api/v1/attachments/';

function attachmentURL(id) {
  return ATTACHMENT_ROOT + encodeURIComponent(id);
}

function statusCircle(memo) {
  if (memo.status === 'completed') {
    return `<button class="check" type="button" data-action="cycle" aria-label="标记为未开始"><svg><use href="#i-check"/></svg></button>`;
  }
  if (memo.status === 'in_progress') {
    return `<button class="check" type="button" data-action="cycle" aria-label="标记为已完成"><svg><use href="#i-dot"/></svg></button>`;
  }
  return `<button class="check" type="button" data-action="cycle" aria-label="标记为进行中"><svg><use href="#i-check"/></svg></button>`;
}

function attachmentStrip(memo) {
  const ids = memo.attachmentIds || [];
  if (!ids.length) return '';
  const thumbs = ids
    .map(
      (id) =>
        `<button class="thumb" type="button" data-action="preview" data-src="${escapeHtml(attachmentURL(id))}">` +
        `<img loading="lazy" decoding="async" src="${escapeHtml(attachmentURL(id))}" alt="附件图片"></button>`
    )
    .join('');
  return `<div class="thumbs">${thumbs}</div>`;
}

export function memoCardHTML(memo, { query = '' } = {}) {
  return rowHTML(memo, query, statusCircle(memo));
}

function tool(action, name, title, pressed) {
  const state = pressed === undefined ? '' : `aria-pressed="${pressed}"`;
  return `<button type="button" class="icon-btn" data-action="${action}" aria-label="${title}" title="${title}" ${state}>${icon(name)}</button>`;
}

export function detailHTML(memo, query) {
  const { title, body, report } = noteParts(memo);
  const today = isMarkedToday(memo.todayOn);
  const important = memo.priority === 'important';
  const overdue = memo.status !== 'completed' && Date.parse(memo.remindAt) <= Date.now();
  const reminder = memo.remindAt && memo.status !== 'completed' ? `<button class="badge remind${overdue ? ' overdue' : ''}" type="button" data-action="edit">${icon('bell')}${escapeHtml(overdue ? '已到提醒' : formatReminderTime(memo.remindAt))}</button>` : '';
  const tags = (memo.tags || []).map((tag) => tagButton(tag)).join('');
  const stamp = formatTime(memo.createdAt);
  return `<article data-id="${escapeHtml(memo.id)}" class="reader ${memo.status}">
    <header class="detail-head">
      <button class="icon-btn back-btn" type="button" data-back aria-label="返回列表">${icon('back')}</button>
      <div class="note-status">${statusCircle(memo)}${STATUS_LABELS[memo.status]}</div>
      <div class="note-tools">
        ${tool('today', 'sun', today ? '移出今日待办' : '加入今日待办', today)}
        ${tool('priority', 'flag', important ? '取消重要' : '标为重要', important)}
        ${tool('copy', 'copy', '复制待办')}
        ${tool('edit', 'edit', '编辑待办')}
        ${tool('delete', 'trash', '删除待办')}
      </div>
    </header>
    <div class="paper">
      <div class="paper-inner">
        <div class="note-info">${tags}${reminder}${memo.pinned ? `<span title="已置顶">${icon('pin')}</span>` : ''}
          <time datetime="${escapeHtml(memo.createdAt)}">${escapeHtml(stamp)} 创建</time>
        </div>
        <section class="original" data-action="edit" title="编辑待办">
          <h2 class="${title.length > 56 ? 'long-title' : ''}">${linkifyHTML(title, query)}</h2>
          ${body ? `<p class="content-text">${linkifyHTML(body, query)}</p>` : ''}
        </section>
        ${attachmentStrip(memo)}
        ${report ? `<section class="dispatch-report"><h3>${icon('feather')} Hermes · ${escapeHtml(report.label)}<small>任务 ${escapeHtml(report.task)}</small></h3><p class="content-text">${linkifyHTML(report.text, query)}</p></section>` : ''}
      </div>
    </div>
  </article>`;
}

export function listHTML(memos, options = {}) {
  const { query = '', status = 'all', tag = '', limit = Number.POSITIVE_INFINITY } = options;
  const visible = memos.filter((memo) => {
    if (status !== 'all' && memo.status !== status) return false;
    if (tag && !(memo.tags || []).includes(tag)) return false;
    return true;
  });
  if (!visible.length) return { html: '', count: 0, shown: 0 };
  const groups = [
    ['in_progress', '进行中'],
    ['not_started', '未开始'],
    ['completed', '已完成']
  ];
  let html = '';
  let shown = 0;
  // 置顶条目整体排在最前，其余条目再按状态分组（分页计数包含置顶条目）。
  const pinned = visible.filter((memo) => memo.pinned);
  const rest = visible.filter((memo) => !memo.pinned);
  if (pinned.length) {
    html += `<h2 class="group-label">置顶 · ${pinned.length}</h2>`;
    const slice = pinned.slice(0, limit);
    html += slice.map((memo) => memoCardHTML(memo, { query })).join('');
    shown += slice.length;
  }
  for (const [key, label] of groups) {
    if (shown >= limit) break;
    const items = rest.filter((memo) => memo.status === key);
    if (!items.length) continue;
    if (status === 'all') html += `<h2 class="group-label">${label} · ${items.length}</h2>`;
    const slice = items.slice(0, limit - shown);
    html += slice.map((memo) => memoCardHTML(memo, { query })).join('');
    shown += slice.length;
  }
  return { html, count: visible.length, shown };
}

function segmented(name, current, options) {
  return `<div class="segmented" data-group="${name}">${options
    .map(
      ([value, label, tone]) =>
        `<button type="button" data-value="${value}" data-tone="${tone || ''}" aria-pressed="${value === current}">${label}</button>`
    )
    .join('')}</div>`;
}

export function attachmentsEditor(drafts) {
  const items = drafts
    .map(
      (draft, index) => `<div class="attach${draft.uploading ? ' uploading' : ''}" data-index="${index}">
        ${draft.uploading ? '<span class="spinner"></span>' : `<img src="${escapeHtml(attachmentURL(draft.id))}" alt="待保存图片">`}
        <button class="remove" type="button" data-action="remove-attachment" aria-label="移除图片"><svg><use href="#i-close"/></svg></button>
      </div>`
    )
    .join('');
  return `<div class="attach-row" id="attach-row">
    ${items}
    <button class="attach add" type="button" data-action="add-attachment" aria-label="添加图片">
      <svg><use href="#i-image"/></svg><span>照片</span>
    </button>
    <input id="attach-input" type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden>
  </div>`;
}

export function composerHTML(draft) {
  const { memo, content, tags, priority, status, attachments, pinned, remindAt, restored } = draft;
  const title = memo ? '编辑待办' : '新建待办';
  const remindHint = remindAt ? `已设：${formatReminderTime(remindAt)}` : '到时间后，页面打开时会在应用内提醒';
  return `<div class="sheet-head">
      <h2>${title}</h2>
      <button class="icon-btn" type="button" data-action="close-sheet" aria-label="关闭"><svg><use href="#i-close"/></svg></button>
    </div>
    <div class="sheet-body">
      ${restored ? `<div class="draft-note" role="status">
        <span>已恢复上次未保存的草稿</span>
        <button class="link-btn" type="button" data-action="discard-draft">清除草稿</button>
      </div>` : ''}
      <div class="field">
        <textarea id="compose-content" class="compose" placeholder="写点什么… 支持换行" enterkeyhint="enter">${escapeHtml(content)}</textarea>
        <p class="field-hint">保存时会自动去掉空白行</p>
      </div>
      <div class="field">
        <label class="field-label" for="compose-tags">标签</label>
        <input id="compose-tags" class="text-input" type="text" value="${escapeHtml(tags)}" placeholder="工作 生活（空格分隔，留空自动加 TODO）" autocomplete="off">
      </div>
      <div class="field">
        <span class="field-label">重要程度</span>
        ${segmented('priority', priority, [
          ['unimportant', '不重要', ''],
          ['important', '重要', 'important']
        ])}
      </div>
      <div class="field">
        <span class="field-label">状态</span>
        ${segmented('status', status, [
          ['not_started', '未开始', ''],
          ['in_progress', '进行中', 'progress'],
          ['completed', '已完成', 'done']
        ])}
      </div>
      <div class="field">
        <span class="field-label">置顶</span>
        <button class="switch-row${pinned ? ' on' : ''}" id="toggle-pin" type="button" data-action="toggle-pin" aria-pressed="${Boolean(pinned)}">
          <svg><use href="#i-pin"/></svg>
          <span class="switch-label">${pinned ? '已置顶，排在列表最前' : '置顶到列表最前'}</span>
          <i class="switch" aria-hidden="true"></i>
        </button>
      </div>
      <div class="field">
        <div class="field-head">
          <label class="field-label" for="compose-remind">提醒</label>
          <button class="link-btn${remindAt ? '' : ' hidden'}" id="clear-remind" type="button" data-action="clear-remind">清除提醒</button>
        </div>
        <div class="preset-row">
          ${reminderPresets()
            .map(
              (preset) =>
                `<button class="preset" type="button" data-action="remind-preset" data-iso="${escapeHtml(preset.iso)}">${escapeHtml(preset.label)}</button>`
            )
            .join('')}
        </div>
        <input id="compose-remind" class="text-input" type="datetime-local" value="${escapeHtml(toDatetimeLocalValue(remindAt))}" aria-label="自定义提醒时间">
        <p class="field-hint" id="remind-hint">${escapeHtml(remindHint)}</p>
      </div>
      <div class="field">
        <span class="field-label">图片</span>
        ${attachmentsEditor(attachments)}
      </div>
      ${memo ? `<p class="field-hint">创建于 ${escapeHtml(formatTime(memo.createdAt))} · 版本 ${escapeHtml(memo.version)}</p>` : ''}
    </div>
    <div class="sheet-foot">
      <button class="btn ghost" type="button" data-action="cancel-compose">取消</button>
      <button class="btn primary" type="button" data-action="save" id="compose-save">保存</button>
    </div>`;
}

export function trashHTML(memos) {
  const items = memos.length
    ? memos
        .map(
          (memo) => `<div class="trash-item" data-id="${escapeHtml(memo.id)}">
            <div class="memo-body">
              <p class="content-text">${escapeHtml(memo.content || '图片备忘')}</p>
              <div class="meta"><time>${escapeHtml(formatTime(memo.updatedAt))}</time></div>
            </div>
            <div class="trash-actions">
              <button class="btn ghost" type="button" data-action="restore"><svg><use href="#i-restore"/></svg>恢复</button>
              <button class="btn danger" type="button" data-action="purge">彻底删除</button>
            </div>
          </div>`
        )
        .join('')
    : '<p class="sheet-note">回收站是空的。</p>';
  return `<div class="sheet-head">
      <h2>回收站</h2>
      <button class="icon-btn" type="button" data-action="close-sheet" aria-label="关闭"><svg><use href="#i-close"/></svg></button>
    </div>
    <div class="sheet-body">
      <p class="sheet-note">删除的待办会先放到这里，可恢复；彻底删除后无法找回。</p>
      ${items}
    </div>
    <div class="sheet-foot">
      <button class="btn ghost" type="button" data-action="close-sheet">关闭</button>
    </div>`;
}

export function statusLabel(status) {
  return STATUS_LABELS[status] || status;
}
