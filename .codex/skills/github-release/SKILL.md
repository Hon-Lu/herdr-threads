---
name: github-release
description: Prepare release notes, check a proposed version, or publish an approved GitHub release for Herdr Threads.
---

# Herdr Threads releases

Read the [project release procedure](../../../.claude/skills/github-release/SKILL.md)
in this checkout. Use it for release scope, compatibility checks, the English notes
format and the review and publication steps.

When preparing a branch or PR, compare the proposed changes with the last release tag.
Include the version bump if the maintainer requested it. Mention any changes already
on the branch that the release would include. Keep the release draft in the system
temporary directory.

A request to push a branch or open a PR only covers that branch or PR. Once the
maintainer approves publication, recheck the reviewed notes against the commit on
main that will be tagged.
