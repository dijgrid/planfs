# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.6.0] - 2026-12-25

### Added
- `planfs git validate-commits <base>..<head>` fails unless every commit in the range names an open task, for use in Git hooks and CI.

## [1.5.0] - 2026-08-30

### Added
- Board task cards now show a concise description derived from the task's leading Markdown prose.
- Task dependencies can be reviewed prominently and managed through an ID/title search instead of an all-task checkbox grid.
- Acceptance criteria and questions can be completed directly from the task editor while preserving the human-owned Markdown source.
- Task and epic tags now use compact chips beside the title with focused add and remove controls.

### Changed
- Reorganized task and epic editors around metadata, overview prose, and fully expanded ticket sections for easier reading.
- Replaced prominent semantic-analysis terminology with neutral content, suggestion, reference, and notice language.
- Removed task and epic Links JSON controls while preserving existing link metadata during structured saves.

## [1.4.1] - 2026-08-21

### Changed
- Shortened generated PlanFS agent guidance and added the 1.4 semantic inspection, formatting, and validation commands.
- Made `planfs ai initialize` explicitly tested for both creating a missing `AGENTS.md` block and refreshing an existing marked block without disturbing surrounding guidance.

## [1.4.0] - 2026-08-21

### Added
- Versioned semantic planning context in core and `planfs ai context`, with compact JSON, human-readable text, readiness, source traceability, and resolved authoritative relationships.
- Loss-aware semantic Markdown parsing, inspection, validation, formatting, and optional local advisory analysis.
- Semantic content and diagnostics in the VS Code structured item editor.

### Changed
- Unified task, epic, milestone, and decision opening behind `PlanFS: Open Item`.
- Split repository, CLI, editor, board, and insights responsibilities into smaller focused modules.
- Kept semantic formatting opt-in with preview, idempotence, and stale-write protection.

## [1.3.0] - 2026-08-12

### Added
- Plan format versioning with previewable migrations and compatibility checks.
- CLI workflows for general entity updates, saved filters, Git-native history, and plan-health diagnostics.
- Complete decision lifecycle, task Findings, archive disposition, and unfinished-work protection workflows.
- Real VS Code extension-host smoke coverage for release verification.

### Changed
- Structured editors now protect drafts from refresh loss and detect conflicting writes.
- VS Code views now preserve state across coalesced repository refreshes and behave consistently in multi-root workspaces.
- Validation supports strict warning modes and clearer plan-health diagnostics.

## [1.2.0] - 2026-07-30

### Added
- Milestone structured editors now show derived completion and delivery-health rollups and allow tasks to be assigned or removed without duplicating membership in milestone files.
- Board and Next Work views now support a workspace-local active milestone focus that composes with scope, search, and saved filters.
- AI planning helpers now support portable generated commands, optimistic concurrency for task updates, selective summary sections, minified JSON, and concise text summaries.

### Changed
- Refocused the VS Code Marketplace README on extension workflows, clarified that the Marketplace extension does not install the CLI, and removed the extension's Preview designation for the next stable release.
- Clarified milestone target dates as delivery commitments and epic target dates as optional planning horizons across documentation and VS Code planning surfaces.
- VS Code backlog view now supports a browse-and-edit workflow with a selected-item editor, ordered card list, grouping/filter controls, and Markdown section rendering.
- VS Code structured editors no longer expose a raw Markdown body textarea; full body editing stays in Markdown files while common sections render in the editor.

## [0.8.0] - 2026-06-21

### Added
- Backlog refinement metadata, ordering, CLI workflows, hygiene review, and a dedicated VS Code backlog view distinct from Next Work recommendations.
- Board planning workbench improvements including details drawer, view switching, quick actions, swimlane grouping, contextual task creation, bulk updates, and collapsed terminal states.
- Next Work ranking APIs, CLI command, and VS Code board mode for ready, active, review, blocked, and later work.
- Visual planning improvements for dependency graphs, timeline navigation, epic-scoped task boards, and developer suggestions in UI inputs.
- Pull request planning summaries, branch-aware planning views, and CI validation workflows.
- Repository initialization commands for CLI and VS Code.
- CLI support for creating epics and milestones.
- VS Code Marketplace packaging metadata, icons, and release workflow documentation.
- Core file parsing library (planfs-core)
- VS Code extension with Explorer view
- CLI validation tool
- Entity schemas (Task, Epic, Milestone, Decision)
- File format specification
- Getting Started guide
- Architecture documentation
- Implementation roadmap

### Planned
- Kanban board view
- Dependency graph visualization
- Timeline/roadmap view
- Git integration (commit linking)
- GitHub/GitLab/Azure DevOps integration
- CI/CD validation workflows

## [0.1.0] - 2026-06-14

### Added
- Initial project setup
- Documentation structure
- Repository scaffolding

---

## Development Phases

### Phase 1: MVP
- Core functionality: File parsing and validation
- Basic VS Code extension
- CLI tool for querying and validation

### Phase 2: Enhanced Features
- Kanban board view
- Form-based editors
- Advanced filtering

### Phase 3: Visualization
- Dependency graphs
- Timeline views
- Reporting

### Phase 4: Collaboration
- PR/MR integration
- CI/CD validation
- Branch-aware planning

### Phase 5: Advanced Features
- Custom fields and templates
- Bulk operations
- Performance optimizations
- Risk and requirement management

---

## Version History

Keep this file up to date as releases are prepared.
