// The pages' addresses.
//   /                                  the home
//   /o/<id>[/<section>]                one orchestration
//   /questions                         every open question
//   /rapports[/<project>]              every report, or one project's
//   /rapports/<project>/<file>         one report

export const SECTIONS = ['lignes', 'pr', 'objectifs', 'questions', 'todo', 'rapports']

export function routeOf(pathname) {
  let parts
  try {
    parts = pathname.split('/').filter(Boolean).map(decodeURIComponent)
  } catch {
    return { page: 'missing' }
  }
  const [head, first, second] = parts
  if (parts.length === 0) return { page: 'home' }
  if (head === 'o' && first !== undefined && parts.length <= 3 && (second === undefined || SECTIONS.includes(second))) return { page: 'orchestration', id: first, section: second ?? null }
  if (head === 'questions' && parts.length === 1) return { page: 'questions' }
  if (head === 'rapports' && parts.length <= 2) return { page: 'reports', project: first ?? null }
  if (head === 'rapports' && parts.length === 3) return { page: 'report', project: first, file: second }
  return { page: 'missing' }
}

export const orchestrationPath = (id, section) => `/o/${encodeURIComponent(id)}${section === undefined ? '' : `/${section}`}`
export const reportPath = report => `/rapports/${encodeURIComponent(report.project)}/${encodeURIComponent(report.file)}`

/** What a page reads before it is drawn. */
export const needs = route => ({
  state: '/api/state',
  ...(route.page === 'orchestration' ? { detail: `/api/orchestrations/${encodeURIComponent(route.id)}`, reports: '/api/reports' } : {}),
  ...(route.page === 'questions' ? { questions: '/api/questions' } : {}),
  ...(route.page === 'reports' ? { reports: '/api/reports' } : {}),
  ...(route.page === 'report' ? { report: `/api/reports/${encodeURIComponent(route.project)}/${encodeURIComponent(route.file)}` } : {}),
})
