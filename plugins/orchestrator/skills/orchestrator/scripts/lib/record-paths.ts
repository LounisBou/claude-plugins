// Where the files beside an orchestration's dispatch record live: read by dispatch-record and
// succession (the owner and the goals); and where a pull request's plan note lies. Pure: no file is read here.

/** The file that names the record's owner, beside it. */
export function ownerFileOf(record: string): string {
  return `${record}.owner`
}

/** The spec's goals of the build, beside the record. */
export function goalsFileOf(record: string): string {
  const slash = record.lastIndexOf('/')
  return `${slash < 0 ? '.' : record.slice(0, slash)}/goals.md`
}

/**
 * Under the data root, the rounds a pull request's check plan gave its review, written by the review
 * tool when it writes the plan (hooks/review.ts) and read for the row's lane (dispatch-record.ts).
 */
export function planNotePath(dataRoot: string, repo: string, pr: number): string {
  return `${dataRoot}/yield-plans/${repo.toLowerCase().replace(/[^a-z0-9._-]/g, '_')}-pr${pr}.json`
}
