# PlanFS 1.5.0 Release Notes

PlanFS 1.5 makes the VS Code task and epic experience substantially easier to read and maintain without changing the human-owned Markdown format.

Highlights:

- task and epic editors prioritize metadata, title, overview prose, and fully expanded ticket sections;
- board cards include concise descriptions from each task's leading prose;
- current dependencies are shown prominently and new dependencies can be found by task ID or title;
- acceptance criteria and questions have interactive completion checkboxes whose edits remain drafts until Save;
- ordinary criteria and questions can be converted safely to Markdown task-list items without rewriting unrelated content;
- tags appear as compact chips beside the title with focused add and remove actions;
- user-facing analysis language is quieter, with derived information presented as suggestions, references, and content notices;
- task and epic Links JSON controls are removed while existing link metadata remains intact on structured saves.

All checklist and dependency edits continue through the normal structured-editor save and conflict-protection flow. Markdown remains the source of truth.
