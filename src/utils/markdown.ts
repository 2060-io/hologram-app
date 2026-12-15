export type MarkdownSpan = {
  text: string
  bold?: boolean
  italic?: boolean
  strikethrough?: boolean
  code?: boolean
  heading?: boolean
  quote?: boolean
  url?: string
}

type SpanStyle = Omit<MarkdownSpan, 'text'>

const INVISIBLE = String.raw`\u0000-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF`
const URL_PATTERN = String.raw`https?:\/\/[^\s<>\\${INVISIBLE}]+`
const INVISIBLE_CHARACTERS = new RegExp(`[${INVISIBLE}]`, 'g')
const LOOKS_LIKE_ADDRESS = /:\/\/|[^\s.]\.[^\s.]{2,}/
const LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/
const TRAILING_PUNCTUATION = '.,;:!?\'"*_~'
const QUOTE_BAR = '▎'
// A peer chooses the length of its messages, and matching is quadratic in the length of a line
const MAX_FORMATTED_LENGTH = 20_000
const MAX_FORMATTED_LINE_LENGTH = 1000
const MAX_NESTING = 4
const MAX_SPANS = 500
const MAX_LABEL_LENGTH = 100
const CODE_FENCE = /^\s*```/
const HEADING = /^#{1,6}\s+(\S.*)$/
const QUOTE = /^>\s+(\S.*)$/
const BULLET = /^(\s*)[-*+]\s+(\S.*)$/
const URL_TOKEN = new RegExp(`(?<url>${URL_PATTERN})`, 'gu')
const INLINE_TOKEN = new RegExp(
  [
    '`(?<code>[^`\\n]+)`',
    String.raw`\[(?<label>[^\[\]\n]+)\]\((?<target>${URL_PATTERN})\)`,
    `(?<url>${URL_PATTERN})`,
    String.raw`(?<![\w*])\*\*\*(?<boldItalic>\S(?:[^\n]*?\S)?)\*\*\*(?![\w*])`,
    String.raw`(?<![\w*])\*\*(?<bold>\S(?:[^\n]*?\S)?)\*\*(?![\w*])`,
    String.raw`(?<![\w\\])__(?<boldUnderscore>\S(?:[^\n]*?\S)?)__(?!\w)`,
    String.raw`(?<![\w*])\*(?<italic>[^\s*](?:[^*\n]*[^\s*])?)\*(?![\w*])`,
    String.raw`(?<![\w\\])_(?<italicUnderscore>[^\s_](?:[^\n]*?[^\s_])?)_(?!\w)`,
    String.raw`(?<![\w~])~~(?<strikethrough>\S(?:[^\n]*?\S)?)~~(?![\w~])`,
  ].join('|'),
  'gu'
)

const getUrlHost = (url: string) => url.replace(/^https?:\/\/(?:[^/?#]*@)?([^/?#]*).*$/i, '$1')

const trimUrl = (url: string) => {
  const trailing = url.includes('(') ? TRAILING_PUNCTUATION : `${TRAILING_PUNCTUATION})`
  let end = url.length
  while (end > 0 && trailing.includes(url[end - 1])) end--
  return url.slice(0, end)
}

const getLinkText = (label: string, url: string) => {
  const name = label.replace(INVISIBLE_CHARACTERS, '').replace(/\s+/g, ' ').trim().slice(0, MAX_LABEL_LENGTH)
  // A label that is itself an address could pass for the real one
  return !name || LOOKS_LIKE_ADDRESS.test(name) ? url : `${name} (${getUrlHost(url)})`
}

const parseInline = (text: string, style: SpanStyle = {}, nesting = 0): MarkdownSpan[] => {
  const spans: MarkdownSpan[] = []
  const pushText = (value: string) => {
    if (value) spans.push({ ...style, text: value })
  }
  let position = 0
  const pattern = new RegExp(
    text.length > MAX_FORMATTED_LINE_LENGTH || nesting > MAX_NESTING ? URL_TOKEN : INLINE_TOKEN
  )
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    pushText(text.slice(position, match.index))
    position = match.index + match[0].length
    const groups = match.groups ?? {}
    const bold = groups.bold ?? groups.boldUnderscore
    const italic = groups.italic ?? groups.italicUnderscore
    if (groups.code) {
      spans.push({ ...style, text: groups.code, code: true })
    } else if (groups.target) {
      spans.push({ ...style, text: getLinkText(groups.label, groups.target), url: groups.target })
    } else if (groups.url) {
      const url = trimUrl(groups.url)
      spans.push({ ...style, text: url, url })
      position = match.index + url.length
      pattern.lastIndex = position
    } else if (groups.boldItalic) {
      spans.push(...parseInline(groups.boldItalic, { ...style, bold: true, italic: true }, nesting + 1))
    } else if (bold) {
      spans.push(...parseInline(bold, { ...style, bold: true }, nesting + 1))
    } else if (italic) {
      spans.push(...parseInline(italic, { ...style, italic: true }, nesting + 1))
    } else {
      spans.push(...parseInline(groups.strikethrough, { ...style, strikethrough: true }, nesting + 1))
    }
  }
  pushText(text.slice(position))
  return spans
}

const parseLine = (line: string): MarkdownSpan[] => {
  if (line.length > MAX_FORMATTED_LINE_LENGTH) return parseInline(line)
  const heading = HEADING.exec(line)
  if (heading) return parseInline(heading[1], { heading: true, bold: true })
  const quote = QUOTE.exec(line)
  if (quote) return [{ text: QUOTE_BAR, quote: true }, ...parseInline(quote[1], { quote: true })]
  const bullet = BULLET.exec(line)
  if (bullet) return [{ text: `${bullet[1]}•  ` }, ...parseInline(bullet[2])]
  return parseInline(line)
}

export const parseMarkdown = (text: string): MarkdownSpan[] => {
  if (text.length > MAX_FORMATTED_LENGTH) return [{ text }]
  const lines = text.split(LINE_BREAK)
  const blocks: MarkdownSpan[][] = []
  for (let index = 0; index < lines.length; index++) {
    let closing = index
    if (CODE_FENCE.test(lines[index])) {
      do closing++
      while (closing < lines.length && !CODE_FENCE.test(lines[closing]))
    }
    if (closing > index + 1 && closing < lines.length) {
      blocks.push([{ text: lines.slice(index + 1, closing).join('\n'), code: true }])
      index = closing
    } else {
      blocks.push(parseLine(lines[index]))
    }
  }
  const spans = blocks.flatMap((block, index) => (index > 0 ? [{ text: '\n' }, ...block] : block))
  return spans.length > MAX_SPANS ? [{ text }] : spans
}

export const stripMarkdown = (text: string) =>
  parseMarkdown(text)
    .map(({ text: value }) => (value === QUOTE_BAR ? '' : value))
    .join('')
