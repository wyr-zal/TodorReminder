export type LinkTokenKind = 'text' | 'url' | 'path'

export interface LinkToken {
  kind: LinkTokenKind
  /** 展示文本；路径不含外层引号。 */
  text: string
}

const URL_PATTERN = /https?:\/\/[^\s"'<>，。；：！？、）】》」』]+/g
const QUOTED_PATH_PATTERN = /"(?:[A-Za-z]:[\\/]|\\\\)[^"\r\n]+"/g
const BARE_PATH_PATTERN = /(?:[A-Za-z]:[\\/]|\\\\)[^\s"'<>|?*，。；：！？、）】》」』]+/g

const URL_TRAILING = /[.,;:!?，。；：！？、）】}》」』]+$/
const PATH_TRAILING = /[.,;:!?，。；：！？、）】》」』]+$/

function countChar(text: string, ch: string): number {
  let count = 0
  for (const c of text) if (c === ch) count++
  return count
}

/** 去掉网址末尾标点；成对括号（如 Wikipedia 的 Foo_(bar)）保留，多余的右括号去掉。 */
function trimUrlTrailing(raw: string): string {
  let value = raw
  for (;;) {
    const next = value.replace(URL_TRAILING, '')
    if (next !== value) {
      value = next
      continue
    }
    if (value.endsWith(')') && countChar(value, ')') > countChar(value, '(')) {
      value = value.slice(0, -1)
      continue
    }
    if (value.endsWith(']') && countChar(value, ']') > countChar(value, '[')) {
      value = value.slice(0, -1)
      continue
    }
    break
  }
  return value
}

function isBoundary(text: string, index: number): boolean {
  if (index <= 0) return true
  const prev = text[index - 1]
  return !/[A-Za-z0-9_/\\]/.test(prev)
}

function pushText(tokens: LinkToken[], text: string): void {
  if (!text) return
  const last = tokens[tokens.length - 1]
  if (last && last.kind === 'text') last.text += text
  else tokens.push({ kind: 'text', text })
}

/**
 * 将正文切分为普通文本、http/https 链接和 Windows 本地路径。
 * 支持 `"C:\带 空格\文件.txt"` 引号路径、盘符路径与 UNC 路径；不识别其它协议。
 */
export function tokenizeLinks(text: string): LinkToken[] {
  const tokens: LinkToken[] = []
  let cursor = 0

  while (cursor < text.length) {
    let best: { index: number; kind: 'url' | 'path'; raw: string; value: string } | null = null

    for (const [pattern, kind] of [
      [URL_PATTERN, 'url'],
      [QUOTED_PATH_PATTERN, 'path'],
      [BARE_PATH_PATTERN, 'path']
    ] as const) {
      pattern.lastIndex = cursor
      let match: RegExpExecArray | null
      let candidate: { index: number; kind: 'url' | 'path'; raw: string; value: string } | null = null
      while ((match = pattern.exec(text)) !== null) {
        const index = match.index
        const raw = match[0]
        if (!isBoundary(text, index)) {
          pattern.lastIndex = index + 1
          continue
        }
        if (kind === 'url') {
          const value = trimUrlTrailing(raw)
          if (!/^https?:\/\/./.test(value)) {
            pattern.lastIndex = index + 1
            continue
          }
          candidate = { index, kind, raw, value }
        } else if (raw.startsWith('"')) {
          const value = raw.slice(1, -1)
          if (!value) {
            pattern.lastIndex = index + 1
            continue
          }
          candidate = { index, kind, raw, value }
        } else {
          const value = raw.replace(PATH_TRAILING, '')
          candidate = { index, kind, raw, value }
        }
        break
      }
      // 多个规则都命中时取最靠前的一处；同一位置时引号路径优先于裸路径（按规则顺序）。
      if (candidate && (!best || candidate.index < best.index)) best = candidate
    }

    if (!best) break
    pushText(tokens, text.slice(cursor, best.index))
    if (best.kind === 'url') {
      tokens.push({ kind: 'url', text: best.value })
      cursor = best.index + best.value.length
    } else if (best.raw.startsWith('"')) {
      pushText(tokens, '"')
      tokens.push({ kind: 'path', text: best.value })
      pushText(tokens, '"')
      cursor = best.index + best.raw.length
    } else {
      tokens.push({ kind: 'path', text: best.value })
      cursor = best.index + best.value.length
    }
  }

  pushText(tokens, text.slice(cursor))
  return tokens
}

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}
