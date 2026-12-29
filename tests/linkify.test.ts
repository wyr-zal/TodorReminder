import test from 'node:test'
import assert from 'node:assert/strict'
import { tokenizeLinks, isHttpUrl } from '../src/renderer/utils/linkify.ts'

function summarize(text: string) {
  return tokenizeLinks(text).map(token => [token.kind, token.text])
}

test('tokenizeLinks recognizes http/https URLs and trims trailing punctuation', () => {
  assert.deepEqual(summarize('看 https://example.com/a?b=1。 完'), [
    ['text', '看 '],
    ['url', 'https://example.com/a?b=1'],
    ['text', '。 完']
  ])
  assert.deepEqual(summarize('(http://example.com/x)'), [
    ['text', '('],
    ['url', 'http://example.com/x'],
    ['text', ')']
  ])
  assert.deepEqual(summarize('ftp://example.com/a'), [['text', 'ftp://example.com/a']])
  assert.deepEqual(summarize('https://'), [['text', 'https://']])
  // 短网址（长度不超过 https://）仍应识别
  assert.deepEqual(summarize('打开 http://a 看看'), [
    ['text', '打开 '],
    ['url', 'http://a'],
    ['text', ' 看看']
  ])
  // 成对括号属于网址本身，多余的右括号仍剥离为普通文本
  assert.deepEqual(summarize('见 https://en.wikipedia.org/wiki/Foo_(bar) 条目'), [
    ['text', '见 '],
    ['url', 'https://en.wikipedia.org/wiki/Foo_(bar)'],
    ['text', ' 条目']
  ])
  assert.deepEqual(summarize('(https://en.wikipedia.org/wiki/Foo_(bar))'), [
    ['text', '('],
    ['url', 'https://en.wikipedia.org/wiki/Foo_(bar)'],
    ['text', ')']
  ])
})

test('tokenizeLinks recognizes quoted, drive-letter and UNC paths', () => {
  assert.deepEqual(summarize('打开 "C:\\带 空格\\a.txt" 看看'), [
    ['text', '打开 "'],
    ['path', 'C:\\带 空格\\a.txt'],
    ['text', '" 看看']
  ])
  assert.deepEqual(summarize('文件在 D:/work/note.md，请查收'), [
    ['text', '文件在 '],
    ['path', 'D:/work/note.md'],
    ['text', '，请查收']
  ])
  assert.deepEqual(summarize('共享 \\\\server\\share\\a.txt'), [
    ['text', '共享 '],
    ['path', '\\\\server\\share\\a.txt']
  ])
  // 裸路径末尾的英文句号/逗号属于句子标点，不并入路径
  assert.deepEqual(summarize('文件在 D:/work/note.md. 完'), [
    ['text', '文件在 '],
    ['path', 'D:/work/note.md'],
    ['text', '. 完']
  ])
})

test('tokenizeLinks ignores embedded paths and keeps text intact', () => {
  assert.deepEqual(summarize('abcC:\\x\\y.txt'), [['text', 'abcC:\\x\\y.txt']])
  assert.deepEqual(summarize('普通正文，没有链接'), [['text', '普通正文，没有链接']])
  assert.deepEqual(summarize(''), [])
})

test('isHttpUrl accepts only http and https', () => {
  assert.equal(isHttpUrl('https://example.com/a'), true)
  assert.equal(isHttpUrl('http://example.com'), true)
  assert.equal(isHttpUrl('file:///C:/a.txt'), false)
  assert.equal(isHttpUrl('javascript:alert(1)'), false)
  assert.equal(isHttpUrl('not a url'), false)
})
