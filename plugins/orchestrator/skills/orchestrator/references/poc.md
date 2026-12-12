# PoC

An interface choice is settled with the operator on a PoC set: `<base>/scripts/poc.sh init`, two
variants, three at most, A first, every other one A plus its own variants. Its header gives each
command.

- Each feedback of his goes through `poc.sh feedback` the moment he says it, his words and their
  time; each « validé », whatever tab hears it, through `poc.sh validate`. A worker publishes with
  `poc.sh publish` only, and announces only the links it printed.
- Every pull request of a set, each fix and each validated point or alternative, is one pile, each
  on the previous one's head, whatever `references/phases.md` says of stacks; a validated point's
  pull request carries desktop and phone captures.
- `poc.sh status` is the list of what is validated, open and owed.
