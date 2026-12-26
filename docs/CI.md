# CI Validation

PlanFS validation can run in CI by building the workspace packages and executing the CLI against the repository root.

```sh
npm ci
npm run lint
npm run test:coverage
npm run build --workspaces
xvfb-run -a npm run test:extension-host --workspace=planfs-vscode
node src/cli/dist/cli.js validate --format json
```

The command exits with `0` when the repository is valid and `1` when validation fails or the repository cannot be loaded. The `--format json` option emits machine-readable output for CI logs, bots, and future provider integrations.

Example output:

```json
{
  "valid": true,
  "summary": {
    "entities": 26,
    "tasks": 24,
    "epics": 5,
    "milestones": 5,
    "decisions": 1
  },
  "result": {
    "valid": true,
    "errors": []
  }
}
```

## Requiring A Task On Every Commit

`planfs git validate-commits` checks the commits that are about to land:

```sh
planfs git validate-commits <base>..<head>   # the commits in <head> that are not in <base>
planfs git validate-commits <head>           # the whole history of <head>, for a first push
```

A commit passes when every task ID in its message exists and at least one of those tasks is open:

- A task is open when, at `<base>`, it was not archived and its status was `todo`, `in-progress`, or `review`.
- A task that the range creates also counts as open. The commit that finishes a task can therefore mark it `done`.
- Reopening a finished task in the range does not count. Create a follow-up task instead.
- Closed tasks can be mentioned as long as an open one is named too.
- Merge commits need no task unless they contain changes that none of their parents have, such as a conflict resolution.

| Exit code | Meaning |
|-----------|---------|
| `0` | Every commit passed, or the range is empty |
| `1` | At least one commit failed |
| `2` | The range could not be checked, for example because a commit is missing or the clone is shallow |

The command reads only Git history, so uncommitted files have no effect. CI checkouts need full history (`fetch-depth: 0` with `actions/checkout`). `--format json` lists every failure with its commit, `reason` (`no-task`, `unknown-task`, `closed-task`, or `unreadable-task`), and task IDs.

## GitHub Actions

This repository includes `.github/workflows/planfs.yml`. It runs on pull requests and pushes to `main` when planning files, source files, package files, or the workflow itself change.

The workflow blocks a pull request when:

- TypeScript linting fails
- unit, integration, or coverage checks fail
- the real VS Code extension-host smoke test fails
- `.planfs` files are invalid
- the CLI cannot load the repository
- workspace packages fail to build

## GitLab CI

Use this job in `.gitlab-ci.yml`:

```yaml
planfs_validate:
  image: node:20
  stage: test
  script:
    - npm ci
    - npm run build --workspaces
    - node src/cli/dist/cli.js validate --format json
  rules:
    - changes:
        - .planfs/**/*
        - src/**/*
        - package.json
        - package-lock.json
```

## Azure Pipelines

Use this job in `azure-pipelines.yml`:

```yaml
trigger:
  branches:
    include:
      - main
  paths:
    include:
      - .planfs/*
      - src/*
      - package.json
      - package-lock.json

pr:
  paths:
    include:
      - .planfs/*
      - src/*
      - package.json
      - package-lock.json

pool:
  vmImage: ubuntu-latest

steps:
  - task: NodeTool@0
    inputs:
      versionSpec: '20.x'

  - script: npm ci
    displayName: Install dependencies

  - script: npm run build --workspaces
    displayName: Build workspaces

  - script: node src/cli/dist/cli.js validate --format json
    displayName: Validate PlanFS
```
