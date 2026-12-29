import { useMemo } from 'react'
import { tokenizeLinks } from '../utils/linkify'
import { splitHighlightSegments } from '../utils/memoSearch'

function Highlighted({ text, query }: { text: string; query?: string }) {
  if (!query || !query.trim()) return <>{text}</>
  return (
    <>
      {splitHighlightSegments(text, query).map((segment, index) =>
        segment.matched ? (
          <mark key={index} className="memo-search-highlight">{segment.text}</mark>
        ) : (
          segment.text
        )
      )}
    </>
  )
}

interface MemoRichTextProps {
  text: string
  searchQuery?: string
  onNotice?: (message: string) => void
}

/** 正文展示：普通文本 + 可点击网址 + 可打开/复制的本地路径。 */
function MemoRichText({ text, searchQuery, onNotice }: MemoRichTextProps) {
  const tokens = useMemo(() => tokenizeLinks(text), [text])

  return (
    <>
      {tokens.map((token, index) => {
        if (token.kind === 'url') {
          return (
            <a
              key={index}
              href={token.text}
              title="在浏览器中打开"
              className="memo-inline-link"
              onClick={(event) => {
                event.preventDefault()
                event.stopPropagation()
                if (event.detail > 1) return
                void window.electronAPI.link.openUrl(token.text).then((ok) => {
                  if (!ok) onNotice?.('无法打开该网址，请检查链接')
                })
              }}
              onAuxClick={(event) => {
                // 中键点击默认会新建窗口，阻止它
                event.preventDefault()
                event.stopPropagation()
              }}
              onDoubleClick={(event) => event.stopPropagation()}
            >
              <Highlighted text={token.text} query={searchQuery} />
            </a>
          )
        }
        if (token.kind === 'path') {
          return (
            <button
              key={index}
              type="button"
              title="打开路径（不存在或无法打开时复制）"
              className="memo-inline-link"
              onClick={async (event) => {
                event.preventDefault()
                event.stopPropagation()
                if (event.detail > 1) return
                const result = await window.electronAPI.link.openPath(token.text)
                if (!result.ok) {
                  onNotice?.(
                    result.reason === 'blocked'
                      ? '出于安全考虑未直接打开可执行文件，已复制路径'
                      : '路径不存在或无法打开，已复制路径'
                  )
                }
              }}
              onDoubleClick={(event) => event.stopPropagation()}
            >
              <Highlighted text={token.text} query={searchQuery} />
            </button>
          )
        }
        return <span key={index}><Highlighted text={token.text} query={searchQuery} /></span>
      })}
    </>
  )
}

export default MemoRichText
