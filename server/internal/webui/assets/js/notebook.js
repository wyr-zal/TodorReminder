import { escapeHtml, formatTime, highlight, isMarkedToday, localToday, STATUS_LABELS } from './util.js';

export function icon(name) {
  return `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

const ATTACHMENT_ROOT = '/web/api/v1/attachments/';

function attachmentURL(id) {
  return ATTACHMENT_ROOT + encodeURIComponent(id);
}

// 列表行直接展示图片缩略图，点击打开查看器而不进入详情。
function rowThumbs(memo) {
  const ids = memo.attachmentIds || [];
  if (!ids.length) return '';
  const thumbs = ids.slice(0, 4).map((id) => {
    const src = escapeHtml(attachmentURL(id));
    return `<button class="row-thumb" type="button" data-action="preview" data-src="${src}" aria-label="查看图片">` +
      `<img loading="lazy" decoding="async" src="${src}" alt="附件图片"></button>`;
  }).join('');
  const more = ids.length > 4 ? `<span class="row-more">+${ids.length - 4}</span>` : '';
  return `<div class="row-thumbs">${thumbs}${more}</div>`;
}

// 只识别调度器写入的完整标记。原始文本仍用于搜索、复制和编辑。
export function noteParts(memo) {
  const lines = String(memo.content || '').split(/\r?\n/);
  const header = memo.tags?.includes('Hermes') && /^(已完成|待授权|进行中|执行失败|已取消)：\[任务ID:([\w-]{4,64})\]\s*(.*)$/.exec(lines[0]);
  if (header && lines.length > 1) lines.shift();
  return {
    title: lines.shift() || (memo.attachmentIds?.length ? '图片备忘' : '无标题待办'),
    body: lines.join('\n'),
    report: header ? { label: header[1], task: header[2], text: header[3] } : null
  };
}

export function tagButton(tag, active) {
  const selected = active === undefined ? '' : `aria-pressed="${active}"`;
  const glyph = tag === 'Hermes' ? 'feather' : 'tag';
  return `<button class="${active === undefined ? 'tag' : 'chip'}" type="button" data-action="tag" data-tag="${escapeHtml(tag)}" ${selected}>${icon(glyph)}<span>${escapeHtml(tag)}</span></button>`;
}

const expandedIds = new Set();

function isClipped(el) {
  return Boolean(el) && el.scrollWidth > el.clientWidth + 1;
}

// 列表行展开态：内容被截断时才显示「展开全文」，展开后可看完整标题与正文。
function applyRowState(row) {
  const expanded = expandedIds.has(row.dataset.id);
  row.classList.toggle('expanded', expanded);
  const button = row.querySelector('.row-expand');
  if (!button) return;
  button.textContent = expanded ? '收起' : '展开全文';
  button.setAttribute('aria-expanded', String(expanded));
  button.hidden = expanded ? false : !(isClipped(row.querySelector('.row-title')) || isClipped(row.querySelector('.row-preview')));
}

function refreshRows() {
  for (const row of document.querySelectorAll('#list .note-row')) applyRowState(row);
}

export function toggleExpand(id) {
  if (!id) return;
  if (expandedIds.has(id)) expandedIds.delete(id);
  else expandedIds.add(id);
  const row = [...document.querySelectorAll('#list .note-row')].find((item) => item.dataset.id === id);
  if (row) applyRowState(row);
}

export function rowHTML(memo, query, circle) {
  const { title, body, report } = noteParts(memo);
  const created = memo.status === 'completed' && memo.completedAt ? memo.completedAt : memo.updatedAt;
  const preview = report?.text || body.trim();
  const moment = formatTime(created).replace(/^今天 /, '');
  const tags = (memo.tags || []).slice(0, 2).map((tag) => tagButton(tag)).join('');
  const overdue = memo.remindAt && Date.parse(memo.remindAt) <= Date.now() && memo.status !== 'completed';
  const today = isMarkedToday(memo.todayOn);
  const expanded = expandedIds.has(memo.id);
  return `<article class="memo note-row ${memo.status}${expanded ? ' expanded' : ''}" data-id="${escapeHtml(memo.id)}" data-action="select">
    ${circle}
    <div class="memo-body">
      <div class="row-line">
        <button type="button" class="row-title" data-action="select">${highlight(title, query)}</button>
        <time datetime="${escapeHtml(created)}">${escapeHtml(moment)}</time>
      </div>
      ${preview ? `<div class="row-preview">${highlight(preview, query)}</div>` : ''}
      <button class="row-expand" type="button" data-action="expand" aria-expanded="${expanded}"${expanded ? '' : ' hidden'}>${expanded ? '收起' : '展开全文'}</button>
      ${rowThumbs(memo)}
      <div class="row-meta">${tags}
        ${report ? `<span class="row-state">${escapeHtml(report.label)}</span>` : ''}
        ${memo.attachmentIds?.length ? `<span title="图片">${icon('image')}${memo.attachmentIds.length}</span>` : ''}
        ${memo.pinned ? `<span class="pinned" title="已置顶">${icon('pin')}</span>` : ''}
        ${memo.remindAt && memo.status !== 'completed' ? `<span class="${overdue ? 'overdue' : ''}" title="${escapeHtml(new Date(memo.remindAt).toLocaleString('zh-CN'))}">${icon('bell')}</span>` : ''}
        ${memo.priority === 'important' ? `<span class="urgent" title="重要">${icon('flag')}</span>` : ''}
        <button type="button" data-action="today" aria-pressed="${today}" title="${today ? '移出今日待办' : '加入今日待办'}" aria-label="${today ? '移出今日待办' : '加入今日待办'}">${icon('sun')}</button>
      </div>
    </div>
  </article>`;
}

export function setupNotebook(state, detailHTML) {
  const byId = (id) => document.getElementById(id);
  const app = byId('app');
  const rail = byId('rail');
  const inbox = app.querySelector('.inbox');
  const detail = byId('detail');
  const navButton = byId('rail-open');
  const narrow = window.matchMedia('(max-width: 1060px)');
  const single = window.matchMedia('(max-width: 760px)');
  let selectedId = '';
  let previous = '';
  let previousFilters = '';

  function toggleNav(open, refocus = true) {
    app.classList.toggle('nav-open', open);
    navButton.setAttribute('aria-expanded', String(open));
    rail.inert = narrow.matches && !open;
    inbox.inert = open;
    detail.inert = open;
    if (open) byId('rail-close').focus();
    else if (refocus && narrow.matches) navButton.focus();
  }

  function back() {
    app.classList.remove('reading');
    refreshRows();
    const row = byId('list').querySelector('[aria-current="true"] .row-title');
    row?.focus({ preventScroll: true });
  }

  function resize() {
    toggleNav(false, false);
    if (!single.matches) app.classList.remove('reading');
    refreshRows();
  }
  narrow.addEventListener('change', resize);
  single.addEventListener('change', resize);
  let resizeFrame = 0;
  window.addEventListener('resize', () => {
    cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(refreshRows);
  });
  if (document.fonts?.ready) document.fonts.ready.then(() => refreshRows());
  resize();
  navButton.addEventListener('click', () => toggleNav(true));
  byId('rail-veil').addEventListener('click', () => toggleNav(false));
  rail.addEventListener('click', (event) => {
    if (narrow.matches && event.target.closest('button')) toggleNav(false);
  });
  byId('add-small').addEventListener('click', () => byId('btn-new').click());
  byId('quick-tags').addEventListener('click', (event) => {
    const chip = event.target.closest('[data-quick]');
    if (!chip) return;
    const buttons = rail.querySelectorAll('.chip');
    buttons[Number(chip.dataset.quick)]?.click();
  });
  detail.addEventListener('click', (event) => {
    if (event.target.closest('[data-back]')) back();
  });
  document.addEventListener('keydown', (event) => {
    if (app.classList.contains('hidden') || event.isComposing || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (document.querySelector('.confirm-wrap, dialog[open], #sheet:not(.hidden), #viewer:not(.hidden)')) return;
    if (event.key === 'Escape') {
      if (app.classList.contains('nav-open')) toggleNav(false);
      else if (app.classList.contains('reading')) back();
      return;
    }
    if (event.target.closest('input,textarea,[contenteditable="true"]')) return;
    if (event.key === '/' || event.key.toLowerCase() === 'n') {
      event.preventDefault();
      toggleNav(false, false);
      if (event.key === '/') {
        app.classList.remove('reading');
        byId('search').focus();
      } else byId('btn-new').click();
    }
  });

  function select(memo, userAction = false) {
    const id = memo?.id || '';
    const changed = selectedId !== id;
    selectedId = id;
    for (const row of byId('list').querySelectorAll('.note-row')) {
      if (row.dataset.id === id) row.setAttribute('aria-current', 'true');
      else row.removeAttribute('aria-current');
    }
    if (userAction && single.matches) app.classList.add('reading');
    if (!memo) app.classList.remove('reading');
    const overdue = Boolean(memo?.remindAt) && memo.status !== 'completed' && Date.parse(memo.remindAt) <= Date.now();
    const key = JSON.stringify([id, memo?.version, state.query, memo?.updatedAt, overdue, isMarkedToday(memo?.todayOn), localToday()]);
    if (key !== previous) {
      previous = key;
      const offset = detail.querySelector('.paper')?.scrollTop || 0;
      detail.innerHTML = memo ? detailHTML(memo, state.query) : `<div class="blank-reader">${icon('inbox')}选择一条待办查看详情</div>`;
      if (memo && !changed) detail.querySelector('.paper').scrollTop = offset;
    }
    if (userAction && single.matches) detail.querySelector('[data-back]')?.focus({ preventScroll: true });
  }

  function update() {
    const filters = JSON.stringify([state.query, state.status, state.todayOnly, state.tag, state.sort]);
    if (previousFilters !== filters) inbox.querySelector('.inbox-scroll').scrollTop = 0;
    previousFilters = filters;
    const label = STATUS_LABELS[state.status] || '全部待办';
    byId('list-title').textContent = state.todayOnly ? (state.status === 'all' ? '今日待办' : `今日 · ${label}`) : label;
    const chips = [...rail.querySelectorAll('.chip')];
    const statusQuick = [];
    const tagQuick = [];
    chips.forEach((button, index) => {
      const pressed = button.getAttribute('aria-pressed');
      const title = button.dataset.tag ? `#${button.dataset.tag}` : button.dataset.today ? '今日' : (STATUS_LABELS[button.dataset.status] || '全部');
      const todayClass = button.classList.contains('chip-today') ? ' class="quick-today"' : '';
      const item = `<button type="button" data-quick="${index}" aria-pressed="${pressed}"${todayClass}>${escapeHtml(title)}</button>`;
      if (button.closest('#tag-chips')) tagQuick.push(item);
      else statusQuick.push(item);
    });
    byId('quick-tags').innerHTML =
      `<div class="quick-row" role="group" aria-label="状态筛选">${statusQuick.join('')}</div>` +
      (tagQuick.length
        ? `<div class="quick-row quick-tag-row" role="group" aria-label="标签筛选"><span class="quick-caption" aria-hidden="true">标签</span>${tagQuick.join('')}</div>`
        : '');
    refreshRows();
    const rows = [...byId('list').querySelectorAll('.note-row')];
    const active = rows.find((row) => row.dataset.id === selectedId);
    if (!active) app.classList.remove('reading');
    const id = (active || rows[0])?.dataset.id;
    select(state.memos.find((memo) => memo.id === id));
  }
  return { select, update, back };
}
