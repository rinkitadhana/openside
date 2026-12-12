# Releasing Openside

Each push to `main` refreshes one GitHub release draft. A maintainer decides when to publish. To refresh the draft manually, open **Actions → Releases → Run workflow** and choose `main`.

## Preparing changes

Write PR titles that explain what changed for users. Add a label or use a conventional title before merging. The largest applicable version bump wins.

| Change | Label or title | Example after v0.1.0 |
| --- | --- | --- |
| Breaking change | `breaking-change`, `major`, or `feat!:` | v1.0.0 |
| New feature | `feature`, `enhancement`, `minor`, or `feat:` | v0.2.0 |
| Fix | `bug`, `bugfix`, `fix`, or `fix:` | v0.1.1 |
| Other improvement | Unlabelled PR | v0.1.1 |
| Internal change | `skip-changelog` | Omitted |

The first draft starts at `v0.1.0`. The **Unreleased** section in [CHANGELOG.md](../CHANGELOG.md) covers the project through commit `f9d3574`. Later drafts start from the previous stable release.

## Publishing a milestone

1. Open **Releases** on GitHub and edit the draft. Verify the target commit, CI results, and proposed tag. Choose `v1.0.0` manually when ready for the first stable release if needed.
2. Check the merged PRs and add highlights from direct commits. Review access requirements and any upgrade steps. Make final edits just before publishing because the next push can regenerate the draft.
3. Select **Publish release**. GitHub creates the tag, and the Releases workflow copies the approved notes to the changelog and updates the README badge on `main`.

The workflow needs permission to write repository contents and read pull requests. If a branch rule blocks the documentation commit, resolve that restriction or apply the changes through a PR. Rerunning the publication job skips a version already recorded in the changelog.
