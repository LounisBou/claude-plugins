// Markdown as the reports write it, read into a plain tree and never into HTML: `[tag, attributes, children]`,
// a string for text. dom.js makes the nodes, so nothing a report holds is ever run as markup.

const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/
const FENCE = /^\s*(`{3,}|~{3,})\s*(\S*)/
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/
const INLINE = /(`+)(.+?)\1|\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>)\]]+[^\s<>)\].,;:!?])|\*\*(.+?)\*\*|(?<![\w*])\*([^*\s](?:[^*]*[^*\s])?)\*(?![\w*])/

const isLink = href => /^https?:\/\//i.test(href)

/** The inline tree of one text: code, links, bold and italics. A link to anything but the web stays text. */
export function inline(text) {
  const found = INLINE.exec(text)
  if (found === null) return text === '' ? [] : [text]
  const [whole, ticks, code, label, href, bare, bold, italic] = found
  const node = ticks !== undefined ? ['code', {}, [code.trim()]]
    : label !== undefined ? (isLink(href) ? ['a', { href, rel: 'noreferrer', target: '_blank' }, inline(label)] : ['span', {}, inline(label)])
      : bare !== undefined ? ['a', { href: bare, rel: 'noreferrer', target: '_blank' }, [bare]]
        : bold !== undefined ? ['strong', {}, inline(bold)] : ['em', {}, inline(italic)]
  return [...(found.index > 0 ? [text.slice(0, found.index)] : []), node, ...inline(text.slice(found.index + whole.length))]
}

const cells = line => line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map(cell => cell.trim().replaceAll('\\|', '|'))

const startsBlock = (line, next) => FENCE.test(line) || HEADING.test(line) || RULE.test(line) || LIST.test(line) || /^\s*>/.test(line)
  || (line.includes('|') && next !== undefined && TABLE_RULE.test(next) && next.includes('-'))

function listAt(lines, from) {
  const [, indent, marker] = LIST.exec(lines[from])
  const items = []
  let k = from
  while (k < lines.length) {
    const item = LIST.exec(lines[k])
    if (item === null || item[1].length !== indent.length || /\d/.test(item[2]) !== /\d/.test(marker)) break
    const inner = [item[3]]
    k++
    while (k < lines.length && !(LIST.exec(lines[k])?.[1].length <= indent.length)) {
      if (lines[k].trim() === '' && !/^\s+\S/.test(lines[k + 1] ?? '')) break
      if (!/^\s/.test(lines[k]) && lines[k].trim() !== '' && startsBlock(lines[k], lines[k + 1])) break
      inner.push(lines[k].replace(new RegExp(`^\\s{0,${indent.length + item[2].length + 1}}`), ''))
      k++
    }
    const body = markdown(inner.join('\n'))
    items.push(['li', {}, body[0]?.[0] === 'p' ? [...body[0][2], ...body.slice(1)] : body])
    while (lines[k]?.trim() === '' && LIST.exec(lines[k + 1] ?? '')?.[1].length === indent.length) k++
  }
  return { node: [/\d/.test(marker) ? 'ol' : 'ul', /\d/.test(marker) ? { start: String(Number.parseInt(marker, 10)) } : {}, items], next: k }
}

/** The block tree of a markdown text. */
export function markdown(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const blocks = []
  let k = 0
  while (k < lines.length) {
    const line = lines[k]
    const fence = FENCE.exec(line)
    const heading = HEADING.exec(line)
    if (line.trim() === '') k++
    else if (fence !== null) {
      const body = []
      for (k++; k < lines.length && !lines[k].trim().startsWith(fence[1]); k++) body.push(lines[k])
      k++
      blocks.push(['pre', {}, [['code', {}, [body.join('\n')]]]])
    } else if (heading !== null) {
      blocks.push([`h${heading[1].length}`, {}, inline(heading[2])])
      k++
    } else if (RULE.test(line)) {
      blocks.push(['hr', {}, []])
      k++
    } else if (/^\s*>/.test(line)) {
      const body = []
      for (; k < lines.length && /^\s*>/.test(lines[k]); k++) body.push(lines[k].replace(/^\s*> ?/, ''))
      blocks.push(['blockquote', {}, markdown(body.join('\n'))])
    } else if (LIST.test(line)) {
      const { node, next } = listAt(lines, k)
      blocks.push(node)
      k = next
    } else if (startsBlock(line, lines[k + 1])) {
      const rows = []
      const head = cells(line)
      for (k += 2; k < lines.length && lines[k].includes('|') && lines[k].trim() !== ''; k++) rows.push(cells(lines[k]))
      blocks.push(['table', {}, [
        ['thead', {}, [['tr', {}, head.map(cell => ['th', {}, inline(cell)])]]],
        ['tbody', {}, rows.map(row => ['tr', {}, row.map(cell => ['td', {}, inline(cell)])])],
      ]])
    } else {
      const body = [line]
      for (k++; k < lines.length && lines[k].trim() !== '' && !startsBlock(lines[k], lines[k + 1]); k++) body.push(lines[k])
      blocks.push(['p', {}, inline(body.join(' ').replace(/\s+/g, ' ').trim())])
    }
  }
  return blocks
}
