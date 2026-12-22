// Nodes, built one by one: every text is a text node, whatever it holds.

const SVG = 'http://www.w3.org/2000/svg'
const SVG_TAGS = new Set(['svg', 'path'])

/** An element: `on…` properties are listeners, `null` and `false` attributes are left out, children are nodes, texts or lists. */
export function h(tag, attributes = {}, ...children) {
  const node = SVG_TAGS.has(tag) ? document.createElementNS(SVG, tag) : document.createElement(tag)
  for (const [name, value] of Object.entries(attributes ?? {})) {
    if (value === null || value === undefined || value === false) continue
    if (name.startsWith('on')) node.addEventListener(name.slice(2), value)
    else node.setAttribute(name, value === true ? '' : String(value))
  }
  node.append(...children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false).map(child => (child instanceof Node ? child : String(child))))
  return node
}

/** The nodes of a markdown tree (markdown.js); a table scrolls in its own box. */
export const nodesOf = tree => tree.map(node => {
  if (typeof node === 'string') return node
  const made = h(node[0], node[1], nodesOf(node[2]))
  return node[0] === 'table' ? h('div', { class: 'md-table', tabindex: '0' }, made) : made
})
