"""AI attribution in a pull request's commits: a commit authored or committed by Claude or Anthropic,
or whose message carries a Co-authored-by naming them, a Claude-Session line or an anthropic address.
The local commit hook sees neither a cloud session's commits nor those a merge brings in; the gate reads them here."""

import re

# A name or an email: Claude as a word (a plugin's own name "claude-plugins" is no author), Anthropic anywhere.
_WHO = re.compile(r"\bclaude\b|anthropic", re.I)
# A message line that attributes: a co-author trailer naming them, a session trailer, an anthropic address,
# the "Generated with Claude" signature.
_LINE = re.compile(
    r"^\s*(?:co-authored-by:.*(?:claude|anthropic)|claude-session:|.*@anthropic\b|.*anthropic\.com|generated (?:with|by) .*claude)",
    re.I,
)


def _who(person):
    if not isinstance(person, dict):
        return False
    return any(_WHO.search(person.get(key) or "") for key in ("name", "email"))


def reasons(commit):
    """Why a commit of GitHub's pull request listing carries attribution: a list, empty when it does not."""
    inner = commit.get("commit") if isinstance(commit, dict) else None
    inner = inner if isinstance(inner, dict) else {}
    why = []
    if _who(inner.get("author")):
        why.append("author")
    if _who(inner.get("committer")):
        why.append("committer")
    if any(_LINE.match(line) for line in (inner.get("message") or "").splitlines()):
        why.append("message")
    return why


def found(commits):
    """The commits of a listing that carry attribution, each as 'sha7 (author, message)'."""
    out = []
    for commit in commits if isinstance(commits, list) else []:
        why = reasons(commit)
        if why:
            out.append("%s (%s)" % ((commit.get("sha") or "")[:7], ", ".join(why)))
    return out


def stripped(message):
    """A commit message without its attributing lines, nor the blank lines they leave at its end."""
    lines = [line for line in (message or "").splitlines() if not _LINE.match(line)]
    while lines and not lines[-1].strip():
        lines.pop()
    return "\n".join(lines)


def squash_message(commits):
    """The body of a squash commit as GitHub builds it from several commits ('* subject' then the body of
    each), or a single commit's own message, with the attributing lines left out."""
    messages = [stripped((c.get("commit") or {}).get("message")) for c in commits if isinstance(c, dict)]
    messages = [m for m in messages if m]
    if len(messages) == 1:
        return messages[0].split("\n", 1)[1].lstrip("\n") if "\n" in messages[0] else ""
    return "\n\n".join("* " + m.replace("\n", "\n  ") if "\n" in m else "* " + m for m in messages)
