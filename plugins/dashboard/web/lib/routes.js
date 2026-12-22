// The pages' addresses: one a tab, in the panel's order, and one a report.

export const TABS = [
  { page: 'sessions', path: '/', name: 'Sessions', reads: { sessions: '/api/sessions', decisions: '/api/decisions' } },
  { page: 'questions', path: '/questions', name: 'Questions', reads: { questions: '/api/questions' } },
  { page: 'answers', path: '/reponses', name: 'Réponses', reads: { answers: '/api/answers' } },
  { page: 'decisions', path: '/decisions', name: 'Décisions', reads: { decisions: '/api/decisions' } },
  { page: 'requests', path: '/demandes', name: 'Demandes', reads: { requests: '/api/requests' } },
  { page: 'reports', path: '/rapports', name: 'Rapports', reads: { reports: '/api/reports' } },
]

export function routeOf(pathname) {
  let parts
  try {
    parts = pathname.split('/').filter(Boolean).map(decodeURIComponent)
  } catch {
    return { page: 'missing' }
  }
  const tab = TABS.find(one => one.path === `/${parts.join('/')}`)
  if (tab !== undefined) return { page: tab.page }
  if (parts[0] === 'rapports' && parts.length === 3) return { page: 'report', project: parts[1], file: parts[2] }
  return { page: 'missing' }
}

export const reportPath = report => `/rapports/${encodeURIComponent(report.project)}/${encodeURIComponent(report.file)}`

/** What a page reads before it is drawn: what the tab bar counts, and its own entries. */
export const needs = route => ({
  state: '/api/state',
  ...(route.page === 'report' ? { report: `/api/reports/${encodeURIComponent(route.project)}/${encodeURIComponent(route.file)}` } : TABS.find(one => one.page === route.page)?.reads),
})
