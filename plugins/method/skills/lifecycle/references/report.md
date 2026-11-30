# The report

These sections, in this order:

```
branch:    <type>/<name>, base <sha>
commits:   <short sha> <subject>
files:     <path>
gate:      <command> exit <code>   (one line per run, every run)
checks:    <step> PASS | FAIL: <rows>
deviations: what departs from the plan, and the line that justified it
open questions: what the plan does not settle, one line each
status:    done|blocked|question — <one line>
```

- `done`: delivered. `blocked`: stopped without what the line
  names. `question`: a decision only the operator can take. `waiting — <what is watched>`:
  its background work runs; the module wakes it, so an agent declares no wait.
- An empty section says `none`.
- Name items as `questions.md` says.
- A defect names its installed version (`claude plugin list --json`).
- A role may add lines (a pull request, `E2E:`) after `files:`, never drop one.
- Code parses the last line: nothing follows it.
