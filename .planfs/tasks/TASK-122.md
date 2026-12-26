---
id: TASK-122
title: Require an open task on every commit in a range
status: done
priority: high
assignee: justin
createdAt: 2026-12-26T05:04:50.576Z
updatedAt: 2026-12-26T05:04:50.576Z
---

`planfs git validate-message` accepts a message with no task ID and ignores task status, so it cannot enforce that history records why each change was made. Add a strict command that a Git gate or CI job can call on the commits that are about to land.

## Scope

- Add `planfs git validate-commits <base>..<head>`, with a single commit meaning its whole history.
- Count a task as open if it was open at the base or if the range creates it.
- Read only Git objects, so the result does not depend on the working tree.
- Leave `validate-message` unchanged.

## Acceptance Criteria

- [x] A commit fails when it names no task, names an unknown task, or names only closed tasks.
- [x] The commit that finishes or archives a task passes.
- [x] A first push with no base is checked.
- [x] Merge commits need a task only when they contain changes of their own.
- [x] Failure output names each commit and explains the fix within 40 lines.
- [x] Exit codes distinguish failed commits from a range that could not be checked.
