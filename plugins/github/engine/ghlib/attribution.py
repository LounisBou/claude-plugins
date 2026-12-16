"""AI attribution in a pull request's commits: a commit authored or committed by Claude (the Anthropic noreply
address or the name Claude), or whose message carries a Co-authored-by naming Claude, a Claude-Session line or a
"Generated with Claude" signature.
The local commit hook sees neither a cloud session's commits nor those a merge brings in; the gate reads them here."""

import re

# Claude's identity: the Anthropic noreply address, or the name Claude, alone or with a model after it ("Claude Code",
# "Claude Fable 5.2"). A human named Claude ("Claude Martin") and a plugin's name ("claude-plugins") are no author.
_EMAIL = "noreply@anthropic.com"
_NAME = re.compile(r"claude(?:\s+(?:code|opus|sonnet|haiku|fable|instant|\d).*)?", re.I)
# A "Name <email>" as a trailer or an identity writes it.
_IDENTITY = re.compile(r"^(.*?)\s*<([^>]*)>\s*$")
# The lines that attribute, and only those: a co-author trailer naming Claude, a session trailer, the "Generated with
# Claude" signature (an emoji may lead it). A line that merely mentions Anthropic ("bump @anthropic-ai/sdk") is none.
_TRAILER = re.compile(r"^\s*co-authored-by:(.*)$", re.I)
_LINE = re.compile(r"^\s*claude-session:|^[\W_]*generated (?:with|by) .*claude", re.I)


def _claude(name, email):
    return (email or "").strip().lower() == _EMAIL or bool(_NAME.fullmatch((name or "").strip()))


def _who(person):
    if not isinstance(person, dict):
        return False
    return _claude(person.get("name"), person.get("email"))


def _attributing(line):
    if _LINE.match(line):
        return True
    trailer = _TRAILER.match(line)
    if not trailer:
        return False
    named = _IDENTITY.match(trailer.group(1).strip())
    return _claude(*(named.groups() if named else (trailer.group(1), "")))


def reasons(commit):
    """Why a commit of GitHub's pull request listing carries attribution: a list, empty when it does not."""
    inner = commit.get("commit") if isinstance(commit, dict) else None
    inner = inner if isinstance(inner, dict) else {}
    why = []
    if _who(inner.get("author")):
        why.append("author")
    if _who(inner.get("committer")):
        why.append("committer")
    if any(_attributing(line) for line in (inner.get("message") or "").splitlines()):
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
    lines = [line for line in (message or "").splitlines() if not _attributing(line)]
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
