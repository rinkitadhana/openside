"""Copy a published GitHub release into the project history."""

import json
import os
from pathlib import Path
import re


def record(release):
    tag = release["tag_name"]
    if not re.fullmatch(r"v\d+\.\d+\.\d+", tag):
        raise ValueError(f"Expected a stable version tag, got {tag!r}")

    changelog = Path("CHANGELOG.md")
    history = changelog.read_text(encoding="utf-8")
    if f"## [{tag}](" in history:
        return

    title, _, entries = history.partition("\n")
    # The initial preview is replaced by the maintainer's final wording.
    if entries.strip().startswith("## Unreleased\n"):
        entries = ""
    date = release["published_at"][:10]
    url = release["html_url"]
    notes = (release["body"] or "").strip().replace("\r\n", "\n")
    if not notes:
        raise ValueError("Published release has no notes")
    entry = f"## [{tag}]({url}) — {date}\n\n{notes}"

    readme = Path("README.md")
    content, count = re.subn(
        r"^\[!\[Latest release\].*$",
        f"[![Latest release](https://img.shields.io/badge/release-{tag}-blue.svg)]({url})",
        readme.read_text(encoding="utf-8"),
        flags=re.MULTILINE,
    )
    if count != 1:
        raise ValueError("Expected one latest release badge in README.md")

    changelog.write_text(f"{title}\n\n{entry}\n\n{entries.strip()}".rstrip() + "\n", encoding="utf-8")
    readme.write_text(content, encoding="utf-8")


if __name__ == "__main__":
    event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text(encoding="utf-8"))
    record(event["release"])
