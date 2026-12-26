# Getting Started

## Project Overview

PlanFS is a Git-native project management system built as a VS Code extension with CLI tooling. Project artifacts (tasks, epics, milestones) are stored as Markdown files in the `.planfs/` directory.

## Prerequisites

- **Node.js** 16.x or higher
- **npm** 7.x or higher (or yarn/pnpm)
- **Git** 2.x or higher
- **VS Code** 1.60 or higher (for extension development)

## Repository Structure

```
planfs/
├── src/
│   ├── core/              # Core library (parsing, validation)
│   ├── vscode/            # VS Code extension
│   ├── cli/               # Command-line interface
│   └── schema/            # Entity schemas
├── docs/                  # Documentation
├── examples/              # Example projects
└── package.json
```

## Development Setup

### 1. Clone Repository

```bash
cd planfs
git clone https://github.com/your-org/planfs.git
cd planfs
```

### 2. Install Dependencies

```bash
npm install
```

This installs dependencies for all workspaces (core, vscode, cli).

### 3. Build All Components

```bash
npm run build
```

### 4. Run Tests

```bash
npm test
```

## Component Setup

### planfs-core

Shared library for parsing and validating PlanFS files.

**Develop:**
```bash
cd src/core
npm install
npm run build
npm test
```

**Export types for extension/CLI:**
```bash
npm run build:types
```

### planfs-vscode

VS Code extension providing UI and commands.

**Develop:**
```bash
cd src/vscode
npm install
npm run build
```

**Test in VS Code:**
1. Open `src/vscode` in VS Code
2. Press `F5` to start debugging
3. A new VS Code window opens with the extension installed
4. Open a folder with `.planfs/` directory
5. Click PlanFS icon in Activity Bar

**Package extension:**
```bash
vsce package  # Creates .vsix file
```

### planfs-cli

Command-line tool for validation and management.

**Develop:**
```bash
cd src/cli
npm install
npm link  # Makes 'planfs' command available globally
npm run build
```

**Run commands:**
```bash
planfs init
planfs validate
planfs list tasks
planfs branch
planfs git commit-message
planfs git validate-message "TASK-001: update planning docs"
planfs git validate-commits origin/main..HEAD
planfs pr summary
planfs pr providers --format json
planfs ai initialize
planfs ai summary
planfs ai update-task --id TASK-001 --status in-progress --dry-run
planfs list tasks --status todo --epic EPIC-phase-2-enhanced
planfs create task
```

### planfs-schema

Entity schemas and validation rules.

**Develop:**
```bash
cd src/schema
npm run build
npm test
```

## Creating Your First Project

### 1. Create Project Directory

```bash
mkdir my-project
cd my-project
git init
```

### 2. Initialize PlanFS

```bash
planfs init
```

### 3. Create First Task

Create `.planfs/tasks/TASK-001.md`:

```markdown
---
id: TASK-001
title: Set up project repository
status: todo
priority: high
---

Initialize the project repository with core structure and documentation.

## Acceptance Criteria

- [ ] Repository created
- [ ] Initial commit made
- [ ] README documented
- [ ] Team can clone and build
```

### 4. Validate Repository

```bash
planfs validate
```

Validation always reports warning and error totals. Use `planfs validate --verbose` to inspect warning paths, or `planfs validate --strict` in CI when warnings should fail the build. `planfs validate --format json` includes stable severity and diagnostic-category counts for automation.

Use `planfs doctor` for a focused health report. It separates actionable conditions such as unfinished archived work and stale review tasks from historical-reference noise; `--format json` is suitable for dashboards.

Use `planfs update <id> --dry-run` to preview a normal single-entity metadata change, then replay it with `--expected-updated-at`. Clear an optional field only with an explicit `--clear fieldName`; use `ai update-task` for automation-specific task workflows and `bulk-update-tasks` for bounded task batches.

### 5. Commit to Git

```bash
git add .planfs/
git commit -m "TASK-001: Set up project repository"
```

### 6. Open in VS Code

```bash
code .
```

Install the PlanFS extension and you'll see the PlanFS explorer in the sidebar.

## Common Tasks

### List All Tasks

```bash
planfs list tasks
planfs list tasks --status todo
planfs list tasks --assignee justin
```

### Find Next Work

```bash
planfs next
planfs next --assignee justin
planfs next --epic EPIC-phase-2-enhanced --explain
planfs next --include-blocked
```

`planfs next` ranks actionable work using dependency readiness, task priority, epic priority when present, due dates, milestone or epic target dates, critical-path position, downstream work unblocked, and assignee scope. Use `--explain` to see the ranking reasons behind each recommendation.

### Use AI-Assisted Planning Helpers

```bash
planfs ai initialize
planfs ai summary
planfs ai summary --assignee justin --limit 10
planfs ai summary --only review --compact
planfs ai summary --only blocked --format text
planfs ai context --id TASK-001
planfs ai context --id TASK-001 --format text
planfs ai update-task --id TASK-001 --status in-progress --dry-run
planfs ai update-task --id TASK-001 --status in-progress --expected-updated-at 2026-06-20T00:00:00.000Z
```

`planfs ai summary` emits repository-wide planning context and can select one section with `--only`, minify JSON with `--compact`, or produce concise text. After selecting relevant work, `planfs ai context --id <id>` returns a bounded semantic projection of its intent, recognized sections, criteria, readiness, diagnostics, and resolved authoritative relationships; local advisory prose analysis remains opt-in with `--nlp`. `planfs ai update-task` supports validated dry-run previews and optional `updatedAt` conflict checks before applying. See [AI-Assisted Planning Workflows](./AI_WORKFLOWS.md).

### Create Planning Artifacts from CLI

```bash
planfs create task --title "Write the next thing"
planfs create epic --title "Phase 6 - Polish"
planfs create milestone --title "v0.2" --target-date 2026-09-01
```

The CLI requires `--title` for all created entities. Milestones also require `--target-date`.

### Create Task from VS Code

1. Open command palette (Cmd+Shift+P)
2. Type "PlanFS: Create Task"
3. Enter the task title

### View Kanban Board

1. Open command palette (Cmd+Shift+P)
2. Type "PlanFS: Open Board"
3. Use Status Board mode to drag cards between status columns
4. Switch to Next Work mode to see Ready Now, In Progress, Needs Review, Blocked, and Later groups
5. Use Start work on ready cards to move them to `in-progress`

### Manage Backlog

```bash
planfs backlog capture --title "Investigate flaky import flow"
planfs backlog list --state captured
planfs backlog set-state --id TASK-060 --state ready
planfs backlog review
```

Backlog refinement decides whether work is captured, needs refinement, ready, deferred, or discarded. `planfs next` remains focused on actionable work and does not recommend explicitly non-ready backlog items.

### View Insights

1. Open command palette (Cmd+Shift+P)
2. Type "PlanFS: Open Insights"
3. Review dependency graph, timeline, and reports

### Edit Task

1. Open task file in VS Code editor
2. Edit YAML frontmatter and markdown body
3. Save changes
4. Changes automatically validate

## File Format Basics

### Task

```yaml
---
id: TASK-001
title: Task title
status: todo          # todo | in-progress | review | done
priority: high        # low | medium | high | critical
assignee: username    # optional
epic: EPIC-xxx        # optional
milestone: MILESTONE-xxx  # optional
dependsOn:            # optional
  - TASK-000
tags: []              # optional
refinementState: ready # optional, captured | needs-refinement | ready | deferred | discarded
backlogOrder: 10      # optional, ordered within epic or globally
---

Description of what needs to be done.

## Acceptance Criteria

- [ ] Criterion 1
- [ ] Criterion 2
```

### Epic

```yaml
---
id: EPIC-auth-system
title: Epic title
status: active        # active | completed | on-hold | archived
priority: high        # optional, low | medium | high | critical
owner: username       # optional
---

Description of the epic and its goals.
```

Epic priority uses the same generic values as task priority and can lift related tasks in next-work ranking without replacing task-level priority.

An epic may also include `targetDate` as an optional planning horizon for its scope. Treat it as context, not as the preferred release commitment.

### Milestone

```yaml
---
id: MILESTONE-v1-beta
title: Milestone title
targetDate: 2026-09-01
status: active        # active | completed | delayed
---

What needs to be delivered.
```

Use the milestone `targetDate` for a release, sprint, launch, or checkpoint commitment. Use both an epic planning date and a milestone target date only when the epic horizon adds useful scope context; the milestone remains the delivery date. An epic can omit its date, and tasks can omit milestone membership when neither model helps the work.

See [File Format](./FILE_FORMAT.md) for complete specification.

## Development Workflow

### Adding a Feature

1. Create a branch:
   ```bash
   git checkout -b feature/my-feature
   ```

2. Make changes in appropriate component

3. Build and test:
   ```bash
   npm run build
   npm test
   ```

4. Commit with clear message:
   ```bash
   git commit -m "feat: Add new feature description"
   ```

5. Push and create pull request:
   ```bash
   git push origin feature/my-feature
   ```

### Running Tests

Run all tests:
```bash
npm test
```

Run tests for specific component:
```bash
cd src/core
npm test
```

Run with coverage:
```bash
npm test -- --coverage
```

### Code Quality

Format code:
```bash
npm run format
```

Lint code:
```bash
npm run lint
```

## Debugging

### VS Code Extension

1. Open `src/vscode` in VS Code
2. Set breakpoints in TypeScript files
3. Press F5 to start debugging
4. Test extension in the debug window

### CLI

```bash
node --inspect-brk node_modules/.bin/planfs validate
# Then open chrome://inspect in Chrome
```

### Core Library

```bash
# In src/core
npm test -- --verbose
```

## Example Projects

Check out `examples/` directory for sample projects:

```bash
cd examples/basic-project
planfs validate
planfs list tasks
planfs branch
planfs git commit-message
```

## Troubleshooting

### Extension not showing in VS Code

1. Ensure VS Code is reopened after installation
2. Check if extension is enabled: VS Code → Extensions → PlanFS
3. Check output panel for errors: View → Output

### Validation errors

```bash
planfs validate
```

Shows detailed errors and suggestions for fixes.

### Git issues

Ensure `.planfs/` files are not ignored by `.gitignore`:

```bash
git check-ignore .planfs/
# Should return nothing
```

## Next Steps

1. Read [Architecture](./ARCHITECTURE.md) to understand system design
2. Check [File Format](./FILE_FORMAT.md) for detailed specifications
3. Use `node src/cli/dist/cli.js list tasks` to inspect the PlanFS roadmap
4. Review [Release Process](./RELEASE.md) before packaging or publishing
5. Explore examples in `examples/` directory

## Additional Resources

- [VS Code Extension Guide](https://code.visualstudio.com/api)
- [Markdown Specification](https://spec.commonmark.org/)
- [YAML Specification](https://yaml.org/)
- [JSON Schema Documentation](https://json-schema.org/)

## Getting Help

- **Documentation:** Check the `docs/` directory
- **Examples:** Review `examples/` for reference projects
- **Issues:** Report bugs on GitHub issues
- **Discussions:** Ask questions in GitHub discussions
- **Community:** Join our community chat

---

Happy planning! 🚀
