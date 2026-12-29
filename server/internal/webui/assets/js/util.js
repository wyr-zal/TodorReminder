export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function highlight(text, query) {
  const source = String(text ?? '');
  const needle = String(query ?? '').trim().replace(/^#/, '');
  if (!needle) return escapeHtml(source);
  const lowerSource = source.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  let out = '';
  let index = 0;
  for (;;) {
    const found = lowerSource.indexOf(lowerNeedle, index);
    if (found < 0) {
      out += escapeHtml(source.slice(index));
      return out;
    }
    out += escapeHtml(source.slice(index, found));
    out += `<mark>${escapeHtml(source.slice(found, found + needle.length))}</mark>`;
    index = found + needle.length;
  }
}

// 与桌面端 src/renderer/utils/linkify.ts 相同的分词规则：
// 只识别 http/https 网址、引号内 Windows 路径、盘符路径与 UNC 路径。
const URL_PATTERN = /https?:\/\/[^\s"'<>，。；：！？、）】》」』]+/g;
const QUOTED_PATH_PATTERN = /"(?:[A-Za-z]:[\\/]|\\\\)[^"\r\n]+"/g;
const BARE_PATH_PATTERN = /(?:[A-Za-z]:[\\/]|\\\\)[^\s"'<>|?*，。；：！？、）】》」』]+/g;
const URL_TRAILING = /[.,;:!?，。；：！？、）】}》」』]+$/;
const PATH_TRAILING = /[.,;:!?，。；：！？、）】》」』]+$/;

function countChar(text, ch) {
  let count = 0;
  for (const c of text) if (c === ch) count += 1;
  return count;
}

// 去掉网址末尾标点；成对括号（如 Wikipedia 的 Foo_(bar)）保留，多余的右括号去掉。
function trimUrlTrailing(raw) {
  let value = raw;
  for (;;) {
    const next = value.replace(URL_TRAILING, '');
    if (next !== value) {
      value = next;
      continue;
    }
    if (value.endsWith(')') && countChar(value, ')') > countChar(value, '(')) {
      value = value.slice(0, -1);
      continue;
    }
    if (value.endsWith(']') && countChar(value, ']') > countChar(value, '[')) {
      value = value.slice(0, -1);
      continue;
    }
    break;
  }
  return value;
}

function isLinkBoundary(text, index) {
  if (index <= 0) return true;
  return !/[A-Za-z0-9_/\\]/.test(text[index - 1]);
}

function pushTextToken(tokens, text) {
  if (!text) return;
  const last = tokens[tokens.length - 1];
  if (last && last.kind === 'text') last.text += text;
  else tokens.push({ kind: 'text', text });
}

export function tokenizeLinks(text) {
  const source = String(text ?? '');
  const tokens = [];
  let cursor = 0;
  while (cursor < source.length) {
    let best = null;
    for (const [pattern, kind] of [
      [URL_PATTERN, 'url'],
      [QUOTED_PATH_PATTERN, 'path'],
      [BARE_PATH_PATTERN, 'path']
    ]) {
      pattern.lastIndex = cursor;
      let match;
      let candidate = null;
      while ((match = pattern.exec(source)) !== null) {
        const index = match.index;
        const raw = match[0];
        if (!isLinkBoundary(source, index)) {
          pattern.lastIndex = index + 1;
          continue;
        }
        if (kind === 'url') {
          const value = trimUrlTrailing(raw);
          if (!/^https?:\/\/./.test(value)) {
            pattern.lastIndex = index + 1;
            continue;
          }
          candidate = { index, kind, raw, value };
        } else if (raw.startsWith('"')) {
          const value = raw.slice(1, -1);
          if (!value) {
            pattern.lastIndex = index + 1;
            continue;
          }
          candidate = { index, kind, raw, value };
        } else {
          candidate = { index, kind, raw, value: raw.replace(PATH_TRAILING, '') };
        }
        break;
      }
      // 多个规则都命中时取最靠前的一处；同一位置时引号路径优先于裸路径（按规则顺序）。
      if (candidate && (!best || candidate.index < best.index)) best = candidate;
    }
    if (!best) break;
    pushTextToken(tokens, source.slice(cursor, best.index));
    if (best.kind === 'url') {
      tokens.push({ kind: 'url', text: best.value });
      cursor = best.index + best.value.length;
    } else if (best.raw.startsWith('"')) {
      pushTextToken(tokens, '"');
      tokens.push({ kind: 'path', text: best.value });
      pushTextToken(tokens, '"');
      cursor = best.index + best.raw.length;
    } else {
      tokens.push({ kind: 'path', text: best.value });
      cursor = best.index + best.value.length;
    }
  }
  pushTextToken(tokens, source.slice(cursor));
  return tokens;
}

// 网页端正文：网址新标签打开，本地路径点击复制（浏览器不能打开本机文件），其余沿用搜索高亮。
export function linkifyHTML(text, query) {
  return tokenizeLinks(text)
    .map((token) => {
      if (token.kind === 'url') {
        return `<a class="inline-link" href="${escapeHtml(token.text)}" target="_blank" rel="noopener noreferrer" data-action="open-link">${highlight(token.text, query)}</a>`;
      }
      if (token.kind === 'path') {
        return `<button class="inline-link inline-path" type="button" data-action="copy-path" data-path="${escapeHtml(token.text)}" title="点击复制路径">${highlight(token.text, query)}</button>`;
      }
      return highlight(token.text, query);
    })
    .join('');
}

export function localToday(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function isMarkedToday(todayOn, now = new Date()) {
  return Boolean(todayOn) && todayOn === localToday(now);
}

export function formatReminderTime(iso, now = new Date()) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value) => String(value).padStart(2, '0');
  const hhmm = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startTarget = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const dayDiff = Math.round((startTarget - startToday) / 86_400_000);
  if (dayDiff === 0) return `今天 ${hhmm}`;
  if (dayDiff === 1) return `明天 ${hhmm}`;
  if (dayDiff === -1) return `昨天 ${hhmm}`;
  if (date.getFullYear() === now.getFullYear()) return `${date.getMonth() + 1}月${date.getDate()}日 ${hhmm}`;
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${hhmm}`;
}

export function toDatetimeLocalValue(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function fromDatetimeLocalValue(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

export function reminderPresets(now = new Date()) {
  const oneHourLater = new Date(now.getTime() + 3_600_000);
  const tonight = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 20, 0, 0, 0);
  const tonightRolled = tonight.getTime() <= now.getTime();
  if (tonightRolled) tonight.setDate(tonight.getDate() + 1);
  const tomorrowMorning = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0, 0);
  return [
    { label: '1 小时后', iso: oneHourLater.toISOString() },
    { label: tonightRolled ? '明晚 20:00' : '今晚 20:00', iso: tonight.toISOString() },
    { label: '明早 09:00', iso: tomorrowMorning.toISOString() }
  ];
}

export function parseTags(value) {
  const tags = [];
  const seen = new Set();
  for (const raw of String(value ?? '').split(/[\s,，、]+/)) {
    const tag = raw.replace(/^#+/, '').trim();
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  return tags;
}

// 与桌面端保持一致：保存时删除所有空白行，非空行原样保留。
export function tidyContent(value) {
  const lines = String(value ?? '').split(/\r?\n/);
  const kept = lines.filter((line) => line.trim() !== '');
  return kept.join('\n').trim();
}

export function formatTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfDay = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const dayDiff = Math.round((startOfToday - startOfDay) / 86_400_000);
  const hhmm = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  if (dayDiff === 0) return `今天 ${hhmm}`;
  if (dayDiff === 1) return `昨天 ${hhmm}`;
  if (date.getFullYear() === now.getFullYear()) return `${date.getMonth() + 1}月${date.getDate()}日`;
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

export const STATUS_LABELS = {
  not_started: '未开始',
  in_progress: '进行中',
  completed: '已完成'
};

export const STATUS_ORDER = { in_progress: 0, not_started: 1, completed: 2 };

// 与桌面端 src/renderer/utils/memoSort.ts 的 compareTime 一致：
// 先比时间戳，取不到有效时间时退回按原始时间字符串比较。
function compareTime(a, b, order) {
  const diff = new Date(a).getTime() - new Date(b).getTime();
  if (diff !== 0 && !Number.isNaN(diff)) {
    return order === 'asc' ? diff : -diff;
  }
  const left = String(a ?? '');
  const right = String(b ?? '');
  return order === 'asc' ? left.localeCompare(right) : right.localeCompare(left);
}

// 与桌面端保持同一套排序：进行中 → 未开始 → 已完成；
// 未完成组内重要在前、再按创建时间；已完成组按完成时间、再按创建时间。
export function sortMemos(memos, order = 'desc') {
  return [...memos].sort((a, b) => {
    if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
    const groupDiff = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
    if (groupDiff !== 0) return groupDiff;
    if (a.status === 'completed') {
      const doneDiff = compareTime(a.completedAt ?? a.updatedAt, b.completedAt ?? b.updatedAt, order);
      if (doneDiff !== 0) return doneDiff;
      return compareTime(a.createdAt, b.createdAt, order);
    }
    const priorityDiff = (a.priority === 'important' ? 0 : 1) - (b.priority === 'important' ? 0 : 1);
    if (priorityDiff !== 0) return priorityDiff;
    return compareTime(a.createdAt, b.createdAt, order);
  });
}

export function matchesQuery(memo, query) {
  const needle = String(query ?? '').trim().toLowerCase();
  if (!needle) return true;
  const bare = needle.replace(/^#/, '');
  const haystacks = [memo.content || '', ...(memo.tags || [])];
  return haystacks.some((text) => text.toLowerCase().includes(bare));
}

export function statusCounts(memos) {
  const counts = { all: memos.length, not_started: 0, in_progress: 0, completed: 0 };
  for (const memo of memos) {
    if (counts[memo.status] !== undefined) counts[memo.status] += 1;
  }
  return counts;
}

// 与桌面端 getAllTags（默认「标签按最新修改」）一致：
// 只保留还有未完成待办的标签，按该标签下最近一次更新时间倒序。
export function topTags(memos) {
  const info = new Map();
  for (const memo of memos) {
    const incomplete = memo.status !== 'completed';
    const updatedAt = String(memo.updatedAt || '');
    for (const tag of memo.tags || []) {
      const cur = info.get(tag) || { count: 0, latestUpdatedAt: '' };
      info.set(tag, {
        count: cur.count + (incomplete ? 1 : 0),
        latestUpdatedAt: updatedAt > cur.latestUpdatedAt ? updatedAt : cur.latestUpdatedAt
      });
    }
  }
  return [...info.entries()]
    .filter(([, entry]) => entry.count > 0)
    .sort((a, b) => b[1].latestUpdatedAt.localeCompare(a[1].latestUpdatedAt))
    .map(([tag]) => tag);
}

export function summary(content, fallback = '（无正文）') {
  const text = String(content ?? '').trim();
  return text || fallback;
}

export function prefersReducedMotion() {
  return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
