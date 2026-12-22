// Nodes, built one by one: every text is a text node, whatever it holds.

const SVG = 'http://www.w3.org/2000/svg'
const SVG_TAGS = new Set(['svg', 'path', 'circle', 'rect', 'g'])

/** An element: `on…` properties are listeners, `null` and `false` attributes are left out, children are nodes, texts or lists. */
export function h(tag, attributes = {}, ...children) {
  const node = SVG_TAGS.has(tag) ? document.createElementNS(SVG, tag) : document.createElement(tag)
  for (const [name, value] of Object.entries(attributes ?? {})) {
    if (value === null || value === undefined || value === false) continue
    if (name.startsWith('on')) node.addEventListener(name.slice(2), value)
    else if (name === 'flex') node.style.flexGrow = String(value)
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

const GLYPHS = {
  due: ['M8 2 15 14H1z'],
  ready: ['M4 2.5 13.5 8 4 13.5z'],
  working: ['M8 1.5a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13z'],
  waiting: ['M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zm0 2a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9z', 'M7.1 5h1.8v3l2 1.3-1 1.5L7.1 9z'],
  deferred: ['M3.5 2.5h3v11h-3zM9.5 2.5h3v11h-3z'],
}

/** A row state's mark: a shape of its own, so that the colour never says it alone. */
export const stateIcon = state => h('svg', { class: `icon s-${state}`, viewBox: '0 0 16 16', width: 12, height: 12, 'aria-hidden': 'true' },
  GLYPHS[state].map(d => h('path', { d, fill: 'currentColor', 'fill-rule': 'evenodd' })))
