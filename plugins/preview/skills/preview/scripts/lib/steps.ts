// The test steps of an entry: `## <POINT> <title> — <path?demo=…>` opens a point, `- <gesture> : <expected>`
// adds a line to it; lines before the first point are a point of their own, with no title.

export interface Point {
  readonly title: string
  readonly path: string
  readonly steps: readonly string[]
}

export function parseSteps(text: string): Point[] {
  const points: { title: string; path: string; steps: string[] }[] = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line.startsWith('## ')) {
      const head = line.slice(3)
      const at = head.indexOf(' — /')
      points.push(at < 0 ? { title: head, path: '', steps: [] } : { title: head.slice(0, at), path: `/${head.slice(at + 4)}`, steps: [] })
    } else if (line !== '') {
      if (points.length === 0) points.push({ title: '', path: '', steps: [] })
      points.at(-1)?.steps.push(line.startsWith('- ') ? line.slice(2) : line)
    }
  }
  return points
}

/** The address that opens `path` of entry `id`: `?poc=` sets the cookie, the router keeps the rest of the query. */
export function linkOf(baseUrl: string, id: string, path: string): string {
  const where = path === '' ? '/' : path
  return `${baseUrl}${where}${where.includes('?') ? '&' : '?'}poc=${encodeURIComponent(id)}`
}

/** Each titled point as the publication reports it: its reference (the title's first word), the rest, its link. */
export function pointsOf(points: readonly Point[], baseUrl: string, id: string): { point: string; title: string; link: string }[] {
  return points.filter(point => point.title !== '').map(point => {
    const [reference = '', ...rest] = point.title.split(' ')
    return { point: reference, title: rest.join(' '), link: linkOf(baseUrl, id, point.path) }
  })
}
