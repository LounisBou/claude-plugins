# The spec, the plan, the state file

## The spec

Free prose plus a `## Goals` section the plan and review read: a numbered list, one measurable
outcome each.

## The plan

One file per phase, each naming its scope and non-goals, the files it touches, the tests that
prove it (written first) and its definition of done, every figure with its measuring command; for
each step, the same, smaller.

## The state file

`IMPLEMENTATION.md` beside the plan, the one record of progress:

```
**Codename**: <codename>
**Title**: <title>
**Branch**: <type>/<codename>
**Bump**: major|minor|patch|none
**Artifacts**: local|committed
**Base**: <sha>

| phase | title | status | milestone |
|---|---|---|---|
| 01 | <title> | doing | <commit the current step started from> |
```

Status: `todo`, `doing` or `done`. Core parses it: keep this shape.
