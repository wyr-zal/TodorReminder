const TAG_PATTERN = /#([一-龥\w-]+)/g
const TAG_LINE_PATTERN = /^#[一-龥\w-]+(?:[ \t]+#[一-龥\w-]+)*$/
const TRAILING_TAG_SUFFIX_PATTERN = /(?:[ \t]*#[一-龥\w-]+)+$/

function extractTagsFromSegment(segment: string): string[] {
  return Array.from(segment.matchAll(TAG_PATTERN), match => match[1])
}

/**
 * 提取单行末尾紧跟或空格分隔的连续 #标签 后缀。
 * 拒绝紧接在 `#` 后的匹配，避免把 `##tag` 拆成文本 `#` 与标签 `tag`。
 */
function splitLineTrailingTags(rawLine: string): { line: string; tags: string[] } | null {
  const hasCarriageReturn = rawLine.endsWith('\r')
  const lineWithoutCR = hasCarriageReturn ? rawLine.slice(0, -1) : rawLine
  const trimmedEnd = lineWithoutCR.trimEnd()
  const match = TRAILING_TAG_SUFFIX_PATTERN.exec(trimmedEnd)
  if (!match) return null

  const prefix = trimmedEnd.slice(0, match.index)
  if (prefix.endsWith('#')) return null

  return {
    line: hasCarriageReturn ? `${prefix}\r` : prefix,
    tags: extractTagsFromSegment(match[0])
  }
}

/**
 * 提取编辑正文末尾独立的标签行，以及最后一行非空正文末尾追加的连续 #标签 后缀，
 * 保留前面的正文、行中井号与非末尾井号文本。
 */
export function extractTrailingTags(text: string): { content: string; tags: string[] } {
  const lines = text.split('\n')
  let firstTagLine = lines.length
  let lastContentLine = -1
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim()
    if (!line) continue
    if (!TAG_LINE_PATTERN.test(line)) {
      lastContentLine = index
      break
    }
    firstTagLine = index
  }

  const lineTrailing = lastContentLine >= 0 ? splitLineTrailingTags(lines[lastContentLine]) : null
  if (firstTagLine === lines.length && !lineTrailing) return { content: text, tags: [] }

  const contentEnd = firstTagLine < lines.length ? firstTagLine : lastContentLine + 1
  const contentLines = lines.slice(0, contentEnd)
  if (lineTrailing) contentLines[lastContentLine] = lineTrailing.line

  const trailingLineTags = firstTagLine < lines.length
    ? extractTagsFromSegment(lines.slice(firstTagLine).join('\n'))
    : []

  return {
    content: contentLines.join('\n').replace(/\r$/, ''),
    tags: [...new Set([...(lineTrailing?.tags ?? []), ...trailingLineTags])]
  }
}
