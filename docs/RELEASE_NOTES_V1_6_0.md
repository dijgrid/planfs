# PlanFS 1.6.0 Release Notes

PlanFS 1.6 can require that every commit names an open task, so a repository's history records why each change was made.

Highlights:

- `planfs git validate-commits <base>..<head>` checks each commit in a range and fails when one names no task, an unknown task, or only closed tasks;
- a single commit instead of a range checks its whole history, which covers the first push to an empty repository;
- the commit that finishes a task can also mark it done, and a range can create the task it names;
- merge commits need a task only when they contain changes of their own;
- failures name each commit and explain the fix, and `--format json` provides the full list for automation;
- exit codes separate failed commits (`1`) from a range that could not be checked (`2`).

`planfs git validate-message` is unchanged. See [CI Validation](./CI.md) for the full rules. The VS Code extension has no functional changes in this release.
