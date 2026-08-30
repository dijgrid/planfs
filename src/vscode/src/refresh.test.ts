import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import * as vscode from 'vscode';
import {
  archiveEntity,
  createDecisionTemplate,
  createEpicTemplate,
  createMilestoneTemplate,
  createTaskTemplate,
  ensurePlanfsStructure,
  loadRepository,
  saveEntity
} from 'planfs-core';
import { BacklogProvider } from './backlog';
import { ArchiveProvider } from './archive';
import { BoardProvider, getTaskDescriptionPreview, taskMatchesBoardScope } from './board';
import { createEpicCommand, createMilestoneCommand } from './commands/create';
import { EntityEditorProvider } from './editor';
import { ExplorerProvider } from './explorer';
import { InsightsProvider } from './insights';
import { PlanFSUiPreferences, UI_PREFERENCES } from './preferences';
import {
  selectPlanFSWorkspaceFolder,
  selectPlanFSWorkspaceFolderForUri
} from './workspace';

interface MutableWorkspace {
  workspaceFolders: vscode.WorkspaceFolder[] | undefined;
}

const execFileAsync = promisify(execFile);

class TestMemento implements vscode.Memento {
  private readonly values = new Map<string, unknown>();
  readonly keys = jest.fn(() => Array.from(this.values.keys()));
  readonly get = jest.fn((key: string, defaultValue?: unknown) =>
    this.values.has(key) ? this.values.get(key) : defaultValue
  ) as vscode.Memento['get'];
  readonly update = jest.fn(async (key: string, value: unknown) => {
    if (value === undefined) {
      this.values.delete(key);
      return;
    }
    this.values.set(key, value);
  });
}

jest.mock('planfs-core', () => {
  const actual = jest.requireActual('planfs-core');
  return {
    ...actual,
    getBranchPlanningContext: jest.fn(async () => ({
      available: false,
      message: 'Git unavailable in tests.',
      taskIdsInBranchName: [],
      relatedTaskIds: [],
      changedFiles: [],
      addedTasks: [],
      modifiedTasks: [],
      deletedTaskIds: [],
      conflicts: []
    }))
  };
});

describe('VS Code view refresh workspace selection', () => {
  let tempRoot: string;
  let firstRoot: string;
  let secondRoot: string;
  let firstFolder: vscode.WorkspaceFolder;
  let secondFolder: vscode.WorkspaceFolder;

  beforeEach(async () => {
    jest.clearAllMocks();

    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'planfs-vscode-refresh-'));
    firstRoot = path.join(tempRoot, 'first-project');
    secondRoot = path.join(tempRoot, 'second-project');
    await fs.mkdir(firstRoot);
    await fs.mkdir(secondRoot);
    await ensurePlanfsStructure(firstRoot);
    await ensurePlanfsStructure(secondRoot);

    const firstTask = createTaskTemplate('TASK-001', 'First project task');
    const secondTask = createTaskTemplate('TASK-002', 'Second project disk task');
    await saveEntity(firstRoot, firstTask);
    await saveEntity(secondRoot, secondTask);

    firstFolder = {
      uri: vscode.Uri.file(firstRoot),
      name: 'first-project',
      index: 0
    };
    secondFolder = {
      uri: vscode.Uri.file(secondRoot),
      name: 'second-project',
      index: 1
    };

    (vscode.workspace as unknown as MutableWorkspace).workspaceFolders = [firstFolder, secondFolder];
    selectPlanFSWorkspaceFolder(firstFolder);
  });

  afterEach(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
    (vscode.workspace as unknown as MutableWorkspace).workspaceFolders = undefined;
  });

  it('uses only the leading task paragraph as a concise board-card description', () => {
    expect(getTaskDescriptionPreview([
      'Plan the **release** with [stakeholders](https://example.com).',
      '',
      '## Acceptance Criteria',
      '',
      '- [ ] Do not include this checklist item'
    ].join('\n'))).toBe('Plan the release with stakeholders.');
    expect(getTaskDescriptionPreview('## Acceptance Criteria\n\n- [ ] Checklist only')).toBeUndefined();
    expect(getTaskDescriptionPreview('A'.repeat(300))).toHaveLength(240);
  });

  it('refreshes explorer, board, and insights from the workspace containing the changed task file', async () => {
    const createdTaskUri = vscode.Uri.file(
      path.join(secondRoot, '.planfs', 'tasks', 'TASK-002.md')
    );

    selectPlanFSWorkspaceFolderForUri(createdTaskUri);

    const explorer = new ExplorerProvider();
    await explorer.refresh();
    const taskGroup = (await explorer.getChildren()).find(item => item.type === 'tasks');
    const taskItems = taskGroup ? await explorer.getChildren(taskGroup) : [];
    expect(taskItems.map(item => item.id)).toEqual(['TASK-002']);
    expect(taskItems[0].label).toContain('Second project disk task');

    const board = new BoardProvider(vscode.Uri.file('/extension'));
    await board.open();
    const boardPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;
    expect(boardPanel.webview.html).toContain('TASK-002');
    expect(boardPanel.webview.html).toContain('Second project disk task');
    expect(boardPanel.webview.html).toContain('id="details"');
    expect(boardPanel.webview.html).toContain('renderDetails');
    expect(boardPanel.webview.html).toContain('selectTask(task.id)');
    expect(boardPanel.webview.html).toContain('data-help-context="board"');
    expect(boardPanel.webview.html).toContain('Use the board to move active tasks');
    expect(boardPanel.webview.html).toContain('data-open-entity');
    expect(boardPanel.webview.html).toContain('Open Markdown');
    expect(boardPanel.webview.html).toContain('Copy ID');
    expect(boardPanel.webview.html).not.toContain('bodyPreview');
    expect(boardPanel.webview.html).not.toContain('data-select-task');
    expect(boardPanel.webview.html).not.toContain('TASK-001');

    await boardPanel.webview.postMessage({
      type: 'openEntity',
      entityId: 'TASK-002'
    });
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'planfs.openItem',
      { entity: { id: 'TASK-002' } }
    );

    await boardPanel.webview.postMessage({
      type: 'openTaskFile',
      taskId: 'TASK-002'
    });
    expect(vscode.workspace.openTextDocument).toHaveBeenCalledWith(
      path.join(secondRoot, '.planfs', 'tasks', 'TASK-002.md')
    );
    expect(vscode.window.showTextDocument).toHaveBeenCalled();

    const insights = new InsightsProvider(vscode.Uri.file('/extension'));
    await insights.open();
    const insightsPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[1].value;
    expect(insightsPanel.webview.html).toContain('TASK-002');
    expect(insightsPanel.webview.html).not.toContain('TASK-001');
  });

  it('keeps an open board bound to its repository after the selected workspace changes', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);
    const board = new BoardProvider(vscode.Uri.file('/extension'));
    await board.open();
    const panel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;
    selectPlanFSWorkspaceFolder(secondFolder);
    await board.refresh();
    expect(panel.webview.postedMessages).toContainEqual(expect.objectContaining({
      type: 'updateBoard',
      payload: expect.objectContaining({ tasks: expect.arrayContaining([expect.objectContaining({ id: 'TASK-001' })]) })
    }));
  });

  it('creates epics and milestones from VS Code commands', async () => {
    const explorer = new ExplorerProvider();
    jest.mocked(vscode.window.showInputBox)
      .mockResolvedValueOnce('Launch Work')
      .mockResolvedValueOnce('Beta Release')
      .mockResolvedValueOnce('2026-09-30');

    await createEpicCommand(explorer);
    await createMilestoneCommand(explorer);

    const repository = await loadRepository(firstRoot);
    expect(Array.from(repository.epics.values()).map(epic => epic.title)).toContain('Launch Work');
    expect(Array.from(repository.milestones.values()).map(milestone => milestone.title)).toContain('Beta Release');
    expect(Array.from(repository.milestones.values()).map(milestone => milestone.targetDate)).toContain('2026-09-30');
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(expect.stringMatching(/^Created epic: EPIC-/));
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(expect.stringMatching(/^Created milestone: MILESTONE-/));
    expect(vscode.window.showInputBox).toHaveBeenCalledWith(expect.objectContaining({
      prompt: 'Enter milestone delivery target date'
    }));
  });

  it('renders and updates the backlog view as a separate command surface', async () => {
    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-050', 'Captured backlog task'),
      refinementState: 'captured',
      priority: 'high',
      body: 'Needs later refinement.\n\n## Acceptance Criteria\n\n- [ ] Refine the task'
    });
    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-051', 'Completed captured backlog task'),
      status: 'done',
      refinementState: 'captured'
    });

    const uiPreferences = new PlanFSUiPreferences(new TestMemento());
    await uiPreferences.set(UI_PREFERENCES.backlogPanelsSwapped, true, firstFolder);

    const backlog = new BacklogProvider(vscode.Uri.file('/extension'), uiPreferences);
    await backlog.open();
    const backlogPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;

    expect(backlogPanel.webview.html).toContain('PlanFS Backlog');
    expect(backlogPanel.webview.html).toContain('Captured backlog task');
    expect(backlogPanel.webview.html).not.toContain('Completed captured backlog task');
    expect(backlogPanel.webview.html).toContain('captureBacklogItem');
    expect(backlogPanel.webview.html).toContain('updateBacklogTask');
    expect(backlogPanel.webview.html).toContain('vscode.getState');
    expect(backlogPanel.webview.html).toContain('savedFilterId');
    expect(backlogPanel.webview.html).toContain('persistUiState');
    expect(backlogPanel.webview.html).toContain('class="toolbar backlogToolbar"');
    expect(backlogPanel.webview.html).toContain('class="captureGroup"');
    expect(backlogPanel.webview.html).toContain('class="filterGroup"');
    expect(backlogPanel.webview.html).toContain('grid-template-columns: minmax(180px, 1.35fr) minmax(150px, 0.9fr) minmax(150px, 0.85fr)');
    expect(backlogPanel.webview.html).toContain('@media (max-width: 700px)');
    expect(backlogPanel.webview.html).toContain('.filterGroup { grid-template-columns: 1fr; min-width: 0; }');
    expect(backlogPanel.webview.html).toContain('editorPanel');
    expect(backlogPanel.webview.html).toContain('data-select-task');
    expect(backlogPanel.webview.html).toContain('Open Markdown');
    expect(backlogPanel.webview.html).toContain('Acceptance Criteria');
    expect(backlogPanel.webview.html).toContain('Group by refinement');
    expect(backlogPanel.webview.html).toContain('data-help-context="backlog"');
    expect(backlogPanel.webview.html).toContain('Use the backlog view to capture rough work');
    expect(backlogPanel.webview.html).toContain('"backlogPanelsSwapped":true');
    expect(backlogPanel.webview.html).not.toContain('swapPanels');
    expect(backlogPanel.webview.html).not.toContain('Swap panels');

    await backlogPanel.webview.postMessage({
      type: 'updateBacklogTask',
      task: {
        id: 'TASK-050',
        title: 'Refined backlog task',
        status: 'todo',
        refinementState: 'ready',
        priority: 'critical',
        assignee: 'PlanFS Test',
        tags: ['backlog', 'ux']
      }
    });

    const repository = await loadRepository(firstRoot);
    expect(repository.tasks.get('TASK-050')?.title).toBe('Refined backlog task');
    expect(repository.tasks.get('TASK-050')?.refinementState).toBe('ready');
    expect(repository.tasks.get('TASK-050')?.priority).toBe('critical');
    expect(repository.tasks.get('TASK-050')?.assignee).toBe('PlanFS Test');
    expect(repository.tasks.get('TASK-050')?.tags).toEqual(['backlog', 'ux']);
    expect(repository.tasks.get('TASK-050')?.body).toContain('## Acceptance Criteria');
  });

  it('updates backlog task assignee without being blocked by unrelated invalid task status', async () => {
    await saveEntity(firstRoot, createTaskTemplate('TASK-050', 'Editable backlog task'));
    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-051', 'Legacy status task'),
      status: 'active' as never
    });

    const backlog = new BacklogProvider(vscode.Uri.file('/extension'), new PlanFSUiPreferences(new TestMemento()));
    await backlog.open();
    const backlogPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;

    await backlogPanel.webview.postMessage({
      type: 'updateBacklogTask',
      task: {
        id: 'TASK-050',
        title: 'Editable backlog task',
        assignee: 'PlanFS Test',
        dueDate: '2026-09-01'
      }
    });

    const repository = await loadRepository(firstRoot);
    expect(repository.tasks.get('TASK-050')?.assignee).toBe('PlanFS Test');
    expect(repository.tasks.get('TASK-050')?.dueDate).toBe('2026-09-01T00:00:00.000Z');
    expect(repository.tasks.get('TASK-051')?.status).toBe('active');
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalledWith(
      expect.stringContaining('Schema validation failed for status')
    );
  });

  it('refuses stale backlog form saves without overwriting newer task changes', async () => {
    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-050', 'Original backlog task'),
      assignee: 'Original Owner',
      updatedAt: '2026-07-01T00:00:00.000Z'
    });

    const backlog = new BacklogProvider(
      vscode.Uri.file('/extension'),
      new PlanFSUiPreferences(new TestMemento())
    );
    await backlog.open();
    const backlogPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;

    expect(backlogPanel.webview.html).toContain('expectedUpdatedAt: task.updatedAt ?? null');
    expect(backlogPanel.webview.html).toContain('2026-07-01T00:00:00.000Z');

    const repository = await loadRepository(firstRoot);
    const newerTask = repository.tasks.get('TASK-050')!;
    newerTask.title = 'Newer Markdown title';
    newerTask.assignee = 'New Owner';
    newerTask.updatedAt = '2026-07-02T00:00:00.000Z';
    await saveEntity(firstRoot, newerTask);

    await backlogPanel.webview.postMessage({
      type: 'updateBacklogTask',
      task: {
        id: 'TASK-050',
        expectedUpdatedAt: '2026-07-01T00:00:00.000Z',
        title: 'Stale form title',
        assignee: 'Stale Owner'
      }
    });

    const updated = (await loadRepository(firstRoot)).tasks.get('TASK-050');
    expect(updated?.title).toBe('Newer Markdown title');
    expect(updated?.assignee).toBe('New Owner');
    expect(updated?.updatedAt).toBe('2026-07-02T00:00:00.000Z');
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining('Backlog update conflict')
    );
  });

  it('renders archived tasks and epics in a dedicated archive view', async () => {
    const epic = createEpicTemplate('EPIC-archive', 'Archived epic');
    await saveEntity(firstRoot, epic);
    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-071', 'Archived task'),
      epic: epic.id
    });
    await archiveEntity(firstRoot, epic.id, { includeChildren: true, disposition: 'deferred' });

    const archive = new ArchiveProvider(vscode.Uri.file('/extension'));
    await archive.open();

    const archivePanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;
    expect(archivePanel.webview.html).toContain('PlanFS Archive');
    expect(archivePanel.webview.html).toContain('EPIC-archive');
    expect(archivePanel.webview.html).toContain('TASK-071');
    expect(archivePanel.webview.html).toContain("type: 'restore'");
    expect(archivePanel.webview.html).toContain("type: 'delete'");
    expect(archivePanel.webview.html).toContain('data-help-context="archive"');
    expect(archivePanel.webview.html).toContain('Use the archive to inspect');
  });

  it('opens, restores, and permanently deletes archived items', async () => {
    await saveEntity(firstRoot, createTaskTemplate('TASK-072', 'Restore archived task'));
    await saveEntity(firstRoot, createTaskTemplate('TASK-073', 'Delete archived task'));
    await archiveEntity(firstRoot, 'TASK-072', { disposition: 'deferred' });
    await archiveEntity(firstRoot, 'TASK-073', { disposition: 'cancelled' });

    const archive = new ArchiveProvider(vscode.Uri.file('/extension'));
    await archive.open();
    const archivePanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;

    await archivePanel.webview.postMessage({ type: 'openRaw', id: 'TASK-072' });
    expect(vscode.workspace.openTextDocument).toHaveBeenCalledWith(
      expect.stringContaining(path.join('.planfs', 'archive', 'tasks', 'TASK-072.md'))
    );

    await archivePanel.webview.postMessage({ type: 'restore', id: 'TASK-072' });
    let repository = await loadRepository(firstRoot);
    expect(repository.tasks.has('TASK-072')).toBe(true);
    expect(repository.archivedTasks?.has('TASK-072')).toBe(false);
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith('Restored TASK-072');

    jest.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(undefined);
    await archivePanel.webview.postMessage({ type: 'delete', id: 'TASK-073' });
    repository = await loadRepository(firstRoot);
    expect(repository.archivedTasks?.has('TASK-073')).toBe(true);

    jest.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce('Delete' as never);
    await archivePanel.webview.postMessage({ type: 'delete', id: 'TASK-073' });
    repository = await loadRepository(firstRoot);
    expect(repository.archivedTasks?.has('TASK-073')).toBe(false);
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      'Deleted archived item TASK-073'
    );
  });

  it('refreshes open views through payload messages without replacing their documents', async () => {
    const archived = createTaskTemplate('TASK-refresh-archive', 'Archived refresh task');
    await saveEntity(firstRoot, archived);
    await archiveEntity(firstRoot, archived.id, { disposition: 'deferred' });

    const backlog = new BacklogProvider(vscode.Uri.file('/extension'), new PlanFSUiPreferences(new TestMemento()));
    const archive = new ArchiveProvider(vscode.Uri.file('/extension'));
    const insights = new InsightsProvider(vscode.Uri.file('/extension'));
    await backlog.open();
    await archive.open();
    await insights.open();

    const [backlogPanel, archivePanel, insightsPanel] = jest.mocked(vscode.window.createWebviewPanel).mock.results.map(result => result.value);
    const documents = [backlogPanel.webview.html, archivePanel.webview.html, insightsPanel.webview.html];

    await Promise.all([backlog.refresh(), archive.refresh(), insights.refresh()]);

    expect(backlogPanel.webview.html).toBe(documents[0]);
    expect(archivePanel.webview.html).toBe(documents[1]);
    expect(insightsPanel.webview.html).toBe(documents[2]);
    expect(backlogPanel.webview.postedMessages).toContainEqual(expect.objectContaining({ type: 'updateBacklog' }));
    expect(archivePanel.webview.postedMessages).toContainEqual(expect.objectContaining({ type: 'updateArchive' }));
    expect(insightsPanel.webview.postedMessages).toContainEqual(expect.objectContaining({ type: 'updateInsights' }));
  });

  it('renders visual planning controls for graph and timeline insights', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);

    const insights = new InsightsProvider(vscode.Uri.file('/extension'));
    await insights.open();

    const insightsPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;
    expect(insightsPanel.webview.html).toContain('graphHealth');
    expect(insightsPanel.webview.html).toContain('graphMilestone');
    expect(insightsPanel.webview.html).toContain('zoomInGraph');
    expect(insightsPanel.webview.html).toContain('renderGraphLegend');
    expect(insightsPanel.webview.html).toContain('timelineWindow');
    expect(insightsPanel.webview.html).toContain('timelineGroup');
    expect(insightsPanel.webview.html).toContain('timelineDensity');
    expect(insightsPanel.webview.html).toContain('<button class="tab active" data-tab="timeline">Timeline</button>');
    expect(insightsPanel.webview.html).toContain('const helpButtons = {');
    expect(insightsPanel.webview.html).toContain('"context":"insights.timeline"');
    expect(insightsPanel.webview.html).toContain('"context":"insights.graph"');
    expect(insightsPanel.webview.html).toContain('"context":"insights.reports"');
    expect(insightsPanel.webview.html).toContain('"context":"insights.branch"');
    expect(insightsPanel.webview.html).toContain('Milestones carry delivery commitments');
    expect(insightsPanel.webview.html).toContain("return 'Milestone target date'");
    expect(insightsPanel.webview.html).toContain("return 'Epic planning date'");
    expect(insightsPanel.webview.html).toContain('Trace prerequisite flow');
    expect(insightsPanel.webview.html).toContain('renderTimelineDetails');
  });

  it('updates milestones, exports reports, and opens insight entities', async () => {
    await saveEntity(firstRoot, createMilestoneTemplate(
      'MILESTONE-release',
      'Release milestone',
      '2026-09-01'
    ));

    const insights = new InsightsProvider(vscode.Uri.file('/extension'));
    await insights.open();
    const insightsPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;

    await insightsPanel.webview.postMessage({
      type: 'updateMilestoneDate',
      milestoneId: 'MILESTONE-release',
      targetDate: '2026-10-15'
    });
    expect((await loadRepository(firstRoot)).milestones.get('MILESTONE-release')?.targetDate)
      .toBe('2026-10-15');

    await insightsPanel.webview.postMessage({
      type: 'updateMilestoneDate',
      milestoneId: 'MILESTONE-missing',
      targetDate: '2026-10-20'
    });
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      'Milestone not found: MILESTONE-missing'
    );

    await insightsPanel.webview.postMessage({
      type: 'exportReport',
      format: 'markdown',
      content: '# Release report'
    });
    expect(vscode.workspace.openTextDocument).toHaveBeenCalledWith({
      language: 'markdown',
      content: '# Release report'
    });
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      'Opened MD report in a new editor'
    );

    await insightsPanel.webview.postMessage({ type: 'openEntity', entityId: 'TASK-001' });
    expect(vscode.workspace.openTextDocument).toHaveBeenCalledWith(
      expect.stringContaining('TASK-001.md')
    );
    await insightsPanel.webview.postMessage({ type: 'openEntity', entityId: 'TASK-999' });
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      'PlanFS entity not found: TASK-999'
    );
  });

  it('renders next-work board controls and readiness data', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);

    const epic = createEpicTemplate('EPIC-board', 'Board Epic');
    await saveEntity(firstRoot, epic);
    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-020', 'Open dependency'),
      status: 'todo',
      epic: epic.id
    });
    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-021', 'Blocked board task'),
      status: 'todo',
      dependsOn: ['TASK-020']
    });

    const board = new BoardProvider(vscode.Uri.file('/extension'));
    await board.open();

    const boardPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;
    expect(boardPanel.webview.html).toContain('role="tablist"');
    expect(boardPanel.webview.html).toContain('aria-label="Board view"');
    expect(boardPanel.webview.html).toContain('data-mode="status"');
    expect(boardPanel.webview.html).toContain('data-mode="next-work"');
    expect(boardPanel.webview.html).toContain('aria-selected="true"');
    expect(boardPanel.webview.html).toContain('setBoardMode');
    expect(boardPanel.webview.html).toContain('Next Work');
    expect(boardPanel.webview.html).toContain('Ready Now');
    expect(boardPanel.webview.html).toContain('Needs Review');
    expect(boardPanel.webview.html).toContain('Blocked');
    expect(boardPanel.webview.html).toContain('Start work');
    expect(boardPanel.webview.html).toContain('data-open-entity');
    expect(boardPanel.webview.html).toContain('EPIC-board');
    expect(boardPanel.webview.html).toContain('"readiness":"ready"');
    expect(boardPanel.webview.html).toContain('"readiness":"blocked"');
    expect(boardPanel.webview.html).toContain('Blocked by TASK-020');
  });

  it('can open the board directly in next-work mode', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);

    const board = new BoardProvider(vscode.Uri.file('/extension'));
    await board.open('next-work');

    const boardPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;
    expect(boardPanel.webview.html).toContain('const initialMode = "next-work"');
    expect(boardPanel.webview.html).toContain("initialMode === 'next-work'");
  });

  it('shows a compact next-work quick view in the explorer', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);

    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-020', 'Open dependency'),
      status: 'todo',
      priority: 'medium'
    });
    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-021', 'Top recommended task'),
      status: 'todo',
      priority: 'critical',
      dueDate: '2026-09-01',
      refinementState: 'ready'
    });
    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-022', 'Blocked quick view task'),
      status: 'todo',
      priority: 'high',
      dependsOn: ['TASK-020'],
      refinementState: 'ready'
    });
    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-023', 'Needs refinement task'),
      status: 'todo',
      priority: 'critical',
      refinementState: 'needs-refinement'
    });

    const explorer = new ExplorerProvider();
    await explorer.refresh();

    const rootItems = await explorer.getChildren();
    const nextWorkSection = rootItems.find(item => item.type === 'next-work');
    expect(nextWorkSection).toBeDefined();
    expect(nextWorkSection?.label).toBe('Next Work');
    expect(nextWorkSection?.description).toBe('3 ready');

    const quickItems = nextWorkSection ? await explorer.getChildren(nextWorkSection) : [];
    expect(quickItems.map(item => item.id)).toEqual([
      'TASK-021',
      'TASK-020',
      'TASK-001',
      undefined
    ]);
    expect(quickItems[0].label).toContain('Top recommended task');
    expect(quickItems[0].description).toContain('critical');
    expect(quickItems[0].description).toContain('todo');
    expect(quickItems[0].description).toContain('due 2026-09-01');
    expect(quickItems[0].command).toEqual({
      command: 'planfs.openItem',
      title: 'Open',
      arguments: [quickItems[0]]
    });
    expect(quickItems[3].label).toBe('Open Next Work Board');
    expect(quickItems[3].command).toEqual({
      command: 'planfs.openNextWorkBoard',
      title: 'Open Next Work Board'
    });
  });

  it('shows current work assigned to the current git user in the explorer', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);
    await initializeGitIdentity(firstRoot);

    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-040', 'Active current task'),
      status: 'in-progress',
      priority: 'high',
      assignee: 'PlanFS Test <test@example.com>',
      dueDate: '2026-09-15'
    });
    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-041', 'Review current task'),
      status: 'review',
      priority: 'critical',
      assignee: 'PlanFS Test'
    });
    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-042', 'Other active task'),
      status: 'in-progress',
      priority: 'critical',
      assignee: 'casey'
    });
    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-043', 'Assigned todo task'),
      status: 'todo',
      priority: 'critical',
      assignee: 'PlanFS Test'
    });

    const explorer = new ExplorerProvider();
    await explorer.refresh();

    const rootItems = await explorer.getChildren();
    const currentWorkSection = rootItems.find(item => item.type === 'current-work');
    expect(currentWorkSection).toBeDefined();
    expect(currentWorkSection?.label).toBe('Current Work');
    expect(currentWorkSection?.description).toBe('2 active');

    const currentItems = currentWorkSection ? await explorer.getChildren(currentWorkSection) : [];
    expect(currentItems.map(item => item.id)).toEqual(['TASK-041', 'TASK-040']);
    expect(currentItems[0].label).toContain('Review current task');
    expect(currentItems[0].description).toContain('review');
    expect(currentItems[0].description).toContain('critical');
    expect(currentItems[0].command).toEqual({
      command: 'planfs.openItem',
      title: 'Open',
      arguments: [currentItems[0]]
    });
    expect(rootItems.findIndex(item => item.type === 'current-work')).toBeLessThan(
      rootItems.findIndex(item => item.type === 'next-work')
    );
  });

  it('shows backlog tasks and full backlog entry point in the explorer', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);

    const repository = await loadRepository(firstRoot);
    const existing = repository.tasks.get('TASK-001');
    expect(existing).toBeDefined();
    existing!.status = 'done';
    await saveEntity(firstRoot, existing!);

    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-044', 'Rough backlog task'),
      status: 'todo',
      refinementState: 'captured',
      backlogOrder: 10
    });
    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-045', 'Ready backlog task'),
      status: 'todo',
      priority: 'high',
      body: 'Ready backlog body.',
      dueDate: '2026-09-18',
      refinementState: 'ready',
      backlogOrder: 20
    });
    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-046', 'Discarded backlog task'),
      status: 'todo',
      refinementState: 'discarded',
      backlogOrder: 30
    });
    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-047', 'Done backlog task'),
      status: 'done',
      refinementState: 'captured',
      backlogOrder: 40
    });

    const explorer = new ExplorerProvider();
    await explorer.refresh();

    const rootItems = await explorer.getChildren();
    const backlogSection = rootItems.find(item => item.type === 'backlog');
    expect(backlogSection).toBeDefined();
    expect(backlogSection?.label).toBe('Backlog');
    expect(backlogSection?.description).toBe('2 items | 1 need review');

    const backlogItems = backlogSection ? await explorer.getChildren(backlogSection) : [];
    expect(backlogItems.map(item => item.id)).toEqual(['TASK-044', 'TASK-045', undefined]);
    expect(backlogItems[0].label).toContain('Rough backlog task');
    expect(backlogItems[0].description).toContain('needs review');
    expect(backlogItems[0].tooltip).toContain('Missing body');
    expect(backlogItems[0].tooltip).toContain('Missing priority');
    expect(backlogItems[0].command).toEqual({
      command: 'planfs.openItem',
      title: 'Open',
      arguments: [backlogItems[0]]
    });
    expect(backlogItems[1].description).toContain('ready');
    expect(backlogItems[1].description).toContain('high');
    expect(backlogItems[1].description).toContain('due 2026-09-18');
    expect(backlogItems[2].label).toBe('Open Full Backlog');
    expect(backlogItems[2].command).toEqual({
      command: 'planfs.openBacklog',
      title: 'Open Full Backlog'
    });
  });

  it('refreshes and omits the backlog explorer section when no active backlog tasks remain', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);

    const repository = await loadRepository(firstRoot);
    const existing = repository.tasks.get('TASK-001');
    expect(existing).toBeDefined();
    existing!.status = 'done';
    await saveEntity(firstRoot, existing!);

    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-044', 'Refresh backlog task'),
      status: 'todo',
      refinementState: 'captured',
      backlogOrder: 10
    });

    const explorer = new ExplorerProvider();
    await explorer.refresh();
    let rootItems = await explorer.getChildren();
    expect(rootItems.find(item => item.type === 'backlog')).toBeDefined();

    const refreshed = await loadRepository(firstRoot);
    const task = refreshed.tasks.get('TASK-044');
    expect(task).toBeDefined();
    task!.refinementState = 'discarded';
    await saveEntity(firstRoot, task!);

    await explorer.refresh();
    rootItems = await explorer.getChildren();
    expect(rootItems.find(item => item.type === 'backlog')).toBeUndefined();
  });

  it('omits current work when no active tasks match the current git user', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);
    await initializeGitIdentity(firstRoot);

    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-040', 'Other active task'),
      status: 'in-progress',
      assignee: 'casey'
    });
    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-041', 'Done current task'),
      status: 'done',
      assignee: 'PlanFS Test'
    });

    const explorer = new ExplorerProvider();
    await explorer.refresh();

    const rootItems = await explorer.getChildren();
    expect(rootItems.find(item => item.type === 'current-work')).toBeUndefined();
  });

  it('omits the next-work quick view when no tasks are actionable', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);

    const repository = await loadRepository(firstRoot);
    const task = repository.tasks.get('TASK-001');
    expect(task).toBeDefined();
    task!.status = 'done';
    await saveEntity(firstRoot, task!);

    const explorer = new ExplorerProvider();
    await explorer.refresh();

    const rootItems = await explorer.getChildren();
    expect(rootItems.find(item => item.type === 'next-work')).toBeUndefined();
  });

  it('handles board card quick actions and guarded transitions', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);

    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-030', 'Ready todo task'),
      status: 'todo'
    });
    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-031', 'Active task'),
      status: 'in-progress'
    });
    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-032', 'Review task'),
      status: 'review'
    });
    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-033', 'Finished task'),
      status: 'done'
    });

    const board = new BoardProvider(vscode.Uri.file('/extension'));
    await board.open();

    const boardPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;
    expect(boardPanel.webview.html).not.toContain('data-open-task');
    expect(boardPanel.webview.html).not.toContain('data-copy-task');
    expect(boardPanel.webview.html).toContain('data-open-file');
    expect(boardPanel.webview.html).toContain('data-copy-selected');
    expect(boardPanel.webview.html).toContain('data-transition-task');
    expect(boardPanel.webview.html).toContain('selectTask(task.id)');
    expect(boardPanel.webview.html).toContain('Start work');
    expect(boardPanel.webview.html).toContain('Mark ready for review');
    expect(boardPanel.webview.html).toContain('Mark done');

    await boardPanel.webview.postMessage({
      type: 'copyTaskId',
      taskId: 'TASK-030'
    });
    expect(vscode.env.clipboard.writeText).toHaveBeenCalledWith('TASK-030');
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith('Copied TASK-030');

    await boardPanel.webview.postMessage({
      type: 'transitionTaskStatus',
      taskId: 'TASK-030',
      status: 'in-progress'
    });
    await boardPanel.webview.postMessage({
      type: 'transitionTaskStatus',
      taskId: 'TASK-031',
      status: 'review'
    });
    await boardPanel.webview.postMessage({
      type: 'transitionTaskStatus',
      taskId: 'TASK-032',
      status: 'done'
    });

    let repository = await loadRepository(firstRoot);
    expect(repository.tasks.get('TASK-030')?.status).toBe('in-progress');
    expect(repository.tasks.get('TASK-031')?.status).toBe('review');
    expect(repository.tasks.get('TASK-032')?.status).toBe('done');

    await boardPanel.webview.postMessage({
      type: 'transitionTaskStatus',
      taskId: 'TASK-033',
      status: 'in-progress'
    });

    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      'Cannot move TASK-033 from done to in-progress with this quick action.'
    );
    repository = await loadRepository(firstRoot);
    expect(repository.tasks.get('TASK-033')?.status).toBe('done');
  });

  it('matches task membership for board scope presets', () => {
    expect(taskMatchesBoardScope({ status: 'todo', refinementState: 'ready' }, 'actionable')).toBe(true);
    expect(taskMatchesBoardScope({ status: 'todo', refinementState: 'needs-refinement' }, 'actionable')).toBe(false);
    expect(taskMatchesBoardScope({ status: 'in-progress' }, 'actionable')).toBe(true);
    expect(taskMatchesBoardScope({ status: 'review', refinementState: 'deferred' }, 'actionable')).toBe(true);
    expect(taskMatchesBoardScope({ status: 'done', refinementState: 'ready' }, 'actionable')).toBe(false);

    expect(taskMatchesBoardScope({ status: 'todo', refinementState: 'needs-refinement' }, 'all-open')).toBe(true);
    expect(taskMatchesBoardScope({ status: 'done', refinementState: 'ready' }, 'all-open')).toBe(false);

    expect(taskMatchesBoardScope({ status: 'todo', refinementState: 'captured' }, 'backlog')).toBe(true);
    expect(taskMatchesBoardScope({ status: 'todo', refinementState: 'deferred' }, 'backlog')).toBe(true);
    expect(taskMatchesBoardScope({ status: 'todo', refinementState: 'discarded' }, 'backlog')).toBe(true);
    expect(taskMatchesBoardScope({ status: 'todo', refinementState: 'ready' }, 'backlog')).toBe(false);

    expect(taskMatchesBoardScope({ status: 'done', refinementState: 'discarded' }, 'saved-filter')).toBe(true);
  });

  it('renders board scope presets and persists selected scope', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);

    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-039', 'Scoped board task'),
      refinementState: 'ready' as const
    });

    const preferenceState = new TestMemento();
    const uiPreferences = new PlanFSUiPreferences(preferenceState);
    await uiPreferences.set(UI_PREFERENCES.boardScope, 'backlog', firstFolder);

    const board = new BoardProvider(vscode.Uri.file('/extension'), uiPreferences);
    await board.open();

    const boardPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;
    expect(boardPanel.webview.html).toContain('id="boardScope"');
    expect(boardPanel.webview.html).toContain('value="actionable">Actionable');
    expect(boardPanel.webview.html).toContain('value="all-open">All open');
    expect(boardPanel.webview.html).toContain('value="backlog">Backlog');
    expect(boardPanel.webview.html).toContain('value="saved-filter">Saved filter');
    expect(boardPanel.webview.html).toContain('"boardScope":"backlog"');
    expect(boardPanel.webview.html).toContain("persistDetailsPanelPreference('board.scope'");
    expect(boardPanel.webview.html).toContain('matchesBoardScope(task, boardScope)');

    await boardPanel.webview.postMessage({
      type: 'setBoardPreference',
      key: UI_PREFERENCES.boardScope.key,
      value: 'all-open'
    });

    expect(uiPreferences.get(UI_PREFERENCES.boardScope, firstFolder)).toBe('all-open');
  });

  it('offers active milestone focus and persists it independently of board scope', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);
    const active = createMilestoneTemplate('MILESTONE-focus', 'Focused release', '2026-10-01');
    const completed = { ...createMilestoneTemplate('MILESTONE-done', 'Shipped', '2026-01-01'), status: 'completed' as const };
    await saveEntity(firstRoot, active);
    await saveEntity(firstRoot, completed);
    await saveEntity(firstRoot, { ...createTaskTemplate('TASK-040', 'Focused task'), milestone: active.id, refinementState: 'ready' as const });
    await saveEntity(firstRoot, { ...createTaskTemplate('TASK-041', 'Outside focus'), refinementState: 'ready' as const });

    const uiPreferences = new PlanFSUiPreferences(new TestMemento());
    await uiPreferences.set(UI_PREFERENCES.boardMilestoneFocus, active.id, firstFolder);
    const board = new BoardProvider(vscode.Uri.file('/extension'), uiPreferences);
    await board.open('next-work');

    const boardPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;
    expect(boardPanel.webview.html).toContain('id="milestoneFocus"');
    expect(boardPanel.webview.html).toContain('MILESTONE-focus');
    expect(boardPanel.webview.html).not.toContain('MILESTONE-done · Shipped');
    expect(boardPanel.webview.html).toContain('Focused task');
    expect(boardPanel.webview.html).not.toContain('Outside focus');
    expect(boardPanel.webview.html).toContain('Milestone focus: MILESTONE-focus');
    expect(boardPanel.webview.html).not.toContain('.filter(task => !milestoneFocus || task.milestone === milestoneFocus)');
    expect(boardPanel.webview.html).toContain('criteria.milestone');
    expect(boardPanel.webview.html).toContain('No tasks match ');

    await boardPanel.webview.postMessage({ type: 'setBoardPreference', key: UI_PREFERENCES.boardMilestoneFocus.key, value: '' });
    expect(uiPreferences.get(UI_PREFERENCES.boardMilestoneFocus, firstFolder)).toBe('');
    expect(boardPanel.webview.postedMessages).toContainEqual(expect.objectContaining({
      type: 'updateBoard',
      payload: expect.objectContaining({
        tasks: expect.arrayContaining([expect.objectContaining({ id: 'TASK-041' })]),
        preferences: expect.objectContaining({ milestoneFocus: '' })
      })
    }));
  });

  it('clears a stale milestone focus preference instead of applying a hidden filter', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);
    await saveEntity(firstRoot, {
      ...createMilestoneTemplate('MILESTONE-old-focus', 'Old release', '2026-01-01'),
      status: 'completed' as const
    });
    await saveEntity(firstRoot, { ...createTaskTemplate('TASK-043', 'Still visible'), refinementState: 'ready' as const });

    const uiPreferences = new PlanFSUiPreferences(new TestMemento());
    await uiPreferences.set(UI_PREFERENCES.boardMilestoneFocus, 'MILESTONE-old-focus', firstFolder);
    const board = new BoardProvider(vscode.Uri.file('/extension'), uiPreferences);
    await board.open();

    const boardPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;
    expect(uiPreferences.get(UI_PREFERENCES.boardMilestoneFocus, firstFolder)).toBe('');
    expect(boardPanel.webview.html).toContain('Still visible');
    expect(boardPanel.webview.html).toContain('"milestoneFocus":""');
    expect(boardPanel.webview.html).not.toContain('MILESTONE-old-focus · Old release');
  });

  it('updates board task refinement state without changing execution status', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);

    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-042', 'Backlog movement task'),
      status: 'todo',
      refinementState: 'ready' as const
    });

    const board = new BoardProvider(vscode.Uri.file('/extension'));
    await board.open();

    const boardPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;
    expect(boardPanel.webview.html).toContain('data-refinement-task');
    expect(boardPanel.webview.html).toContain('Move to backlog');
    expect(boardPanel.webview.html).toContain('Mark ready');
    expect(boardPanel.webview.html).toContain('Discard');

    await boardPanel.webview.postMessage({
      type: 'updateTaskRefinementState',
      taskId: 'TASK-042',
      refinementState: 'needs-refinement'
    });
    await boardPanel.webview.postMessage({
      type: 'updateTaskRefinementState',
      taskId: 'TASK-042',
      refinementState: 'deferred'
    });
    await boardPanel.webview.postMessage({
      type: 'updateTaskRefinementState',
      taskId: 'TASK-042',
      refinementState: 'ready'
    });

    jest.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce('Discard' as never);
    await boardPanel.webview.postMessage({
      type: 'updateTaskRefinementState',
      taskId: 'TASK-042',
      refinementState: 'discarded'
    });

    const repository = await loadRepository(firstRoot);
    expect(repository.tasks.get('TASK-042')?.status).toBe('todo');
    expect(repository.tasks.get('TASK-042')?.refinementState).toBe('discarded');
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      'Discard TASK-042 from active planning?',
      { modal: true },
      'Discard'
    );
  });

  it('renders a resizable dismissable board details panel with stored layout preferences', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);

    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-038', 'Resizable details task'),
      status: 'todo'
    });

    const preferenceState = new TestMemento();
    const uiPreferences = new PlanFSUiPreferences(preferenceState);
    await uiPreferences.set(UI_PREFERENCES.boardDetailsPanelWidth, 420, firstFolder);
    await uiPreferences.set(UI_PREFERENCES.boardDetailsPanelCompact, true, firstFolder);

    const board = new BoardProvider(vscode.Uri.file('/extension'), uiPreferences);
    await board.open();

    const boardPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;
    expect(boardPanel.webview.html).toContain('"detailsPanelWidth":420');
    expect(boardPanel.webview.html).toContain('"detailsPanelCompact":true');
    expect(boardPanel.webview.html).toContain('id="content" class="content"');
    expect(boardPanel.webview.html).toContain('detailsResizeHandle');
    expect(boardPanel.webview.html).toContain('data-close-details');
    expect(boardPanel.webview.html).toContain('data-toggle-details-compact');
    expect(boardPanel.webview.html).toContain('detailsPanelHidden = true');
    expect(boardPanel.webview.html).toContain('persistDetailsPanelPreference');
    expect(boardPanel.webview.html).toContain("persistDetailsPanelPreference('board.details.width'");
    expect(boardPanel.webview.html).toContain("persistDetailsPanelPreference('board.details.compact'");

    await boardPanel.webview.postMessage({
      type: 'setBoardPreference',
      key: UI_PREFERENCES.boardDetailsPanelWidth.key,
      value: 999
    });
    await boardPanel.webview.postMessage({
      type: 'setBoardPreference',
      key: UI_PREFERENCES.boardDetailsPanelCompact.key,
      value: false
    });

    expect(uiPreferences.get(UI_PREFERENCES.boardDetailsPanelWidth, firstFolder)).toBe(560);
    expect(uiPreferences.get(UI_PREFERENCES.boardDetailsPanelCompact, firstFolder)).toBe(false);
  });

  it('renders bulk selection controls and applies transactional bulk updates', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);

    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-034', 'First bulk task'),
      status: 'todo'
    });
    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-035', 'Second bulk task'),
      status: 'todo'
    });

    const board = new BoardProvider(vscode.Uri.file('/extension'));
    await board.open();

    const boardPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;
    expect(boardPanel.webview.html).toContain('id="bulkBar"');
    expect(boardPanel.webview.html).toContain('data-bulk-select');
    expect(boardPanel.webview.html).toContain('bulkUpdateTasks');
    expect(boardPanel.webview.html).toContain('selectedBulkTaskIds');
    expect(boardPanel.webview.html).toContain('clearSelection');

    jest.mocked(vscode.window.showInputBox).mockResolvedValueOnce('2d');
    jest.mocked(vscode.window.showInformationMessage).mockResolvedValueOnce('Apply' as never);

    await boardPanel.webview.postMessage({
      type: 'bulkUpdateTasks',
      taskIds: ['TASK-034', 'TASK-035'],
      action: 'estimate'
    });

    const repository = await loadRepository(firstRoot);
    expect(repository.tasks.get('TASK-034')?.estimate).toBe('2d');
    expect(repository.tasks.get('TASK-035')?.estimate).toBe('2d');
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      'Apply Set estimate to 2 tasks?',
      { modal: true },
      'Apply'
    );
  });

  it('blocks invalid bulk updates before writing task files', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);

    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-036', 'Invalid bulk target'),
      status: 'todo'
    });

    const board = new BoardProvider(vscode.Uri.file('/extension'));
    await board.open();
    const boardPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;

    jest.mocked(vscode.window.showInputBox).mockResolvedValueOnce('MILESTONE-missing');
    jest.mocked(vscode.window.showInformationMessage).mockResolvedValueOnce('Apply' as never);

    await boardPanel.webview.postMessage({
      type: 'bulkUpdateTasks',
      taskIds: ['TASK-036'],
      action: 'milestone'
    });

    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining('Bulk update blocked by validation:')
    );
    const repository = await loadRepository(firstRoot);
    expect(repository.tasks.get('TASK-036')?.milestone).toBeUndefined();
  });

  it('blocks stale board bulk updates before writing task files', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);

    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-037', 'Stale bulk target'),
      status: 'todo',
      updatedAt: '2026-06-20T00:00:00.000Z'
    });

    const board = new BoardProvider(vscode.Uri.file('/extension'));
    await board.open();
    const boardPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;

    jest.mocked(vscode.window.showInputBox).mockResolvedValueOnce('review');
    jest.mocked(vscode.window.showInformationMessage).mockResolvedValueOnce('Apply' as never);

    await boardPanel.webview.postMessage({
      type: 'bulkUpdateTasks',
      taskIds: ['TASK-037'],
      action: 'status',
      expectedUpdatedAtByTaskId: {
        'TASK-037': '2026-06-19T00:00:00.000Z'
      }
    });

    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining('Task changed since preview: TASK-037')
    );
    const repository = await loadRepository(firstRoot);
    expect(repository.tasks.get('TASK-037')?.status).toBe('todo');
  });

  it('renders board grouping controls and keeps saved filters in the grouping pipeline', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);

    await fs.mkdir(path.join(firstRoot, '.planfs', 'filters'), { recursive: true });
    await fs.writeFile(
      path.join(firstRoot, '.planfs', 'filters', 'grouped-epic.json'),
      JSON.stringify({
        id: 'grouped-epic',
        name: 'Grouped Epic',
        criteria: {
          epic: 'EPIC-group-a'
        }
      })
    );

    await saveEntity(firstRoot, createEpicTemplate('EPIC-group-a', 'Grouped Epic A'));
    await saveEntity(firstRoot, createEpicTemplate('EPIC-group-b', 'Grouped Epic B'));
    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-040', 'Epic grouped task'),
      status: 'todo',
      epic: 'EPIC-group-a',
      milestone: 'MILESTONE-group',
      assignee: 'PlanFS Test',
      priority: 'high' as const
    });
    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-041', 'Ungrouped task'),
      status: 'review',
      epic: 'EPIC-group-b',
      priority: 'low' as const
    });

    const board = new BoardProvider(vscode.Uri.file('/extension'));
    await board.open();

    const boardPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;
    expect(boardPanel.webview.html).toContain('aria-label="Group tasks"');
    expect(boardPanel.webview.html).toContain('value="none">No grouping');
    expect(boardPanel.webview.html).toContain('value="epic">Group by epic');
    expect(boardPanel.webview.html).toContain('value="milestone">Group by milestone');
    expect(boardPanel.webview.html).toContain('value="assignee">Group by assignee');
    expect(boardPanel.webview.html).toContain('value="priority">Group by priority');
    expect(boardPanel.webview.html).toContain('.swimlane');
    expect(boardPanel.webview.html).toContain("section.className = 'swimlane'");
    expect(boardPanel.webview.html).toContain('function groupTasks');
    expect(boardPanel.webview.html).toContain('function groupingValue');
    expect(boardPanel.webview.html).toContain('function renderSwimlane');
    expect(boardPanel.webview.html).toContain('matchesSavedFilter(task, savedFilter?.criteria)');
    expect(boardPanel.webview.html).toContain('groupTasks(sorted, groupKey)');
    expect(boardPanel.webview.html.indexOf('matchesSavedFilter(task, savedFilter?.criteria)'))
      .toBeLessThan(boardPanel.webview.html.indexOf('groupTasks(sorted, groupKey)'));
    expect(boardPanel.webview.html).toContain('Grouped Epic');
    expect(boardPanel.webview.html).toContain('"epic":"EPIC-group-a"');
    expect(boardPanel.webview.html).toContain('No epic');
    expect(boardPanel.webview.html).toContain('No milestone');
    expect(boardPanel.webview.html).toContain('Unassigned');
    expect(boardPanel.webview.html).toContain('No priority');
  });

  it('renders terminal-state collapse behavior for done columns', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);

    await fs.mkdir(path.join(firstRoot, '.planfs', 'filters'), { recursive: true });
    await fs.writeFile(
      path.join(firstRoot, '.planfs', 'filters', 'finished-board.json'),
      JSON.stringify({
        id: 'finished-board',
        name: 'Finished Board',
        criteria: {
          status: 'done',
          epic: 'EPIC-terminal'
        }
      })
    );

    await saveEntity(firstRoot, createEpicTemplate('EPIC-terminal', 'Terminal Epic'));
    for (let index = 0; index < 7; index += 1) {
      await saveEntity(firstRoot, {
        ...createTaskTemplate(`TASK-08${index}`, `Completed task ${index}`),
        status: 'done',
        epic: 'EPIC-terminal'
      });
    }

    const board = new BoardProvider(vscode.Uri.file('/extension'));
    await board.open();

    const boardPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;
    expect(boardPanel.webview.html).toContain('const terminalStatuses = [');
    expect(boardPanel.webview.html).toContain("const terminalPreviewLimit = 5");
    expect(boardPanel.webview.html).toContain('expandedTerminalColumns');
    expect(boardPanel.webview.html).toContain('terminalSummary');
    expect(boardPanel.webview.html).toContain('completed task');
    expect(boardPanel.webview.html).toContain('Show all');
    expect(boardPanel.webview.html).toContain('Show fewer');
    expect(boardPanel.webview.html).toContain('terminalColumnKey(status, context)');
    expect(boardPanel.webview.html).toContain('stableContext(context)');
    expect(boardPanel.webview.html).toContain('if (task.status ===');
    expect(boardPanel.webview.html).toContain('done');
    expect(boardPanel.webview.html.indexOf('matchesSavedFilter(task, savedFilter?.criteria)'))
      .toBeLessThan(boardPanel.webview.html.indexOf('renderColumn('));
    expect(boardPanel.webview.html).toContain('Finished Board');
    expect(boardPanel.webview.html).toContain('EPIC-terminal');
  });

  it('creates board tasks with reviewed status and metadata context', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);

    const board = new BoardProvider(vscode.Uri.file('/extension'));
    await board.open();
    const boardPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;

    expect(boardPanel.webview.html).toContain('data-create-context');
    expect(boardPanel.webview.html).toContain('savedFilterTaskContext');
    expect(boardPanel.webview.html).toContain('context: rawValue ? { [groupKey]: rawValue } : {}');

    jest.mocked(vscode.window.showInputBox)
      .mockResolvedValueOnce('Review-created task')
      .mockResolvedValueOnce('status=review');

    await boardPanel.webview.postMessage({
      type: 'createTask',
      context: {
        status: 'review'
      }
    });

    let repository = await loadRepository(firstRoot);
    const reviewTask = repository.tasks.get('TASK-002');
    expect(reviewTask?.title).toBe('Review-created task');
    expect(reviewTask?.status).toBe('review');
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith('Created task: TASK-002');

    jest.mocked(vscode.window.showInputBox)
      .mockResolvedValueOnce('Context-created task')
      .mockResolvedValueOnce('status=todo, epic=EPIC-board, milestone=MILESTONE-board, assignee=PlanFS Test, priority=high, tags=board|ux');

    await boardPanel.webview.postMessage({
      type: 'createTask',
      context: {
        status: 'todo',
        epic: 'EPIC-board',
        milestone: 'MILESTONE-board',
        assignee: 'PlanFS Test',
        priority: 'high',
        tags: ['board']
      }
    });

    repository = await loadRepository(firstRoot);
    const contextTask = repository.tasks.get('TASK-003');
    expect(contextTask?.title).toBe('Context-created task');
    expect(contextTask?.status).toBe('todo');
    expect(contextTask?.epic).toBe('EPIC-board');
    expect(contextTask?.milestone).toBe('MILESTONE-board');
    expect(contextTask?.assignee).toBe('PlanFS Test');
    expect(contextTask?.priority).toBe('high');
    expect(contextTask?.tags).toEqual(['board', 'ux']);
  });

  it('does not create a board task when creation is cancelled', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);

    const board = new BoardProvider(vscode.Uri.file('/extension'));
    await board.open();
    const boardPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;

    jest.mocked(vscode.window.showInputBox).mockResolvedValueOnce(undefined);

    await boardPanel.webview.postMessage({
      type: 'createTask',
      context: {
        status: 'todo'
      }
    });

    const repository = await loadRepository(firstRoot);
    expect(repository.tasks.has('TASK-002')).toBe(false);
  });

  it('renders an epic-scoped task board in the structured editor', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);

    const epic = createEpicTemplate('EPIC-refresh', 'Refresh Epic');
    const todoTask = {
      ...createTaskTemplate('TASK-010', 'Todo task'),
      epic: epic.id,
      priority: 'high' as const,
      assignee: 'PlanFS Test',
      dueDate: '2026-07-01'
    };
    const reviewTask = {
      ...createTaskTemplate('TASK-011', 'Review task'),
      epic: epic.id,
      status: 'review' as const,
      milestone: 'MILESTONE-refresh'
    };
    await saveEntity(firstRoot, epic);
    await saveEntity(firstRoot, todoTask);
    await saveEntity(firstRoot, reviewTask);

    const editor = new EntityEditorProvider(vscode.Uri.file('/extension'));
    await editor.open(epic.id);

    const editorPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;
    expect(editorPanel.webview.html).toContain('Epic Task Board');
    expect(editorPanel.webview.html).toContain('todo');
    expect(editorPanel.webview.html).toContain('in-progress');
    expect(editorPanel.webview.html).toContain('review');
    expect(editorPanel.webview.html).toContain('done');
    expect(editorPanel.webview.html).toContain('Todo task');
    expect(editorPanel.webview.html).toContain('Review task');
    expect(editorPanel.webview.html).toContain('developer-options');
    expect(editorPanel.webview.html).toContain('data-open-entity="TASK-010"');
    expect(editorPanel.webview.html).toContain('class="card full compactMeta"');
    expect(editorPanel.webview.html).toContain('class="compactField" data-field="id"');
    expect(editorPanel.webview.html).toContain('class="compactField" data-field="status"');
    expect(editorPanel.webview.html).toContain('class="compactField" data-field="targetDate"');
    expect(editorPanel.webview.html).toContain('name="owner"');
    expect(editorPanel.webview.html).toContain('name="tags"');
    expect(editorPanel.webview.html).toContain('Archive Epic');

    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-012', 'Newly refreshed task'),
      epic: epic.id,
      status: 'in-progress'
    });
    await editor.refresh();
    expect(editorPanel.webview.postedMessages).toContainEqual(expect.objectContaining({
      type: 'updateEditor',
      payload: expect.objectContaining({
        epicBoard: expect.arrayContaining([expect.objectContaining({
          tasks: expect.arrayContaining([expect.objectContaining({ id: 'TASK-012' })])
        })])
      })
    }));
  });

  it('renders epic planning sections and archives epics from the structured editor', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);

    await saveEntity(firstRoot, {
      ...createEpicTemplate('EPIC-editor-archive', 'Editor archive epic'),
      tags: ['planning', 'reader-first'],
      links: { docs: 'https://example.com/epic-notes' },
      body: [
        'Epic body.',
        '',
        '## Acceptance Criteria',
        '',
        '- [ ] Render criteria in the epic editor',
        '',
        '## Notes',
        '',
        'Extra epic note.',
        '',
        '## Questions',
        '',
        '- [x] Should epics support archive here? Yes'
      ].join('\n'),
      metadata: {
        planningModel: 'custom'
      }
    });
    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-031', 'Epic child task'),
      epic: 'EPIC-editor-archive'
    });

    const editor = new EntityEditorProvider(vscode.Uri.file('/extension'));
    await editor.open('EPIC-editor-archive');

    const editorPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;
    expect(editorPanel.webview.html).toContain('Epic content');
    expect(editorPanel.webview.html).toContain('Epic Planning Date');
    expect(editorPanel.webview.html).toContain('Additional metadata');
    expect(editorPanel.webview.html).toContain('planningModel');
    expect(editorPanel.webview.html).toContain('custom');
    expect(editorPanel.webview.html).toContain('Markdown overview');
    expect(editorPanel.webview.html).not.toContain('Semantic inspection');
    expect(editorPanel.webview.html).not.toContain('Shared PlanFS content profile');
    expect(editorPanel.webview.html).not.toContain('Links JSON');
    expect(editorPanel.webview.html).toContain('class="tagChip"');
    expect(editorPanel.webview.html).toContain('data-remove-tag="planning"');
    expect(editorPanel.webview.html).toContain('aria-label="Add tag"');
    expect(editorPanel.webview.html).toContain('Epic body.');
    expect(editorPanel.webview.html).toContain('Extra epic note.');
    expect(editorPanel.webview.html).toContain('Acceptance Criteria');
    expect(editorPanel.webview.html).toContain('Render criteria in the epic editor');
    expect(editorPanel.webview.html).toContain('Questions');
    expect(editorPanel.webview.html).toContain('Archive Epic');
    jest.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce('Archive epic only' as never);
    jest.mocked(vscode.window.showQuickPick).mockResolvedValueOnce({ value: 'deferred' } as never);

    await editorPanel.webview.postMessage({
      type: 'archiveEntity'
    });

    const repository = await loadRepository(firstRoot);
    expect(repository.epics.has('EPIC-editor-archive')).toBe(false);
    expect(repository.archivedEpics?.has('EPIC-editor-archive')).toBe(true);
    expect(repository.archivedEpics?.get('EPIC-editor-archive')?.links).toEqual({
      docs: 'https://example.com/epic-notes'
    });
    expect(repository.tasks.has('TASK-031')).toBe(true);
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith('Archived EPIC-editor-archive');
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('planfs.refreshExplorer');
  });

  it('renders common Markdown sections instead of a raw body field in the structured editor', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);

    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-020', 'Structured body task'),
      priority: 'high',
      tags: ['reader-first', 'ux'],
      links: { docs: 'https://example.com/task-notes' },
      body: [
        'Body intro.',
        '',
        '## Acceptance Criteria',
        '',
        '- [ ] Keep the body in Markdown',
        '- [x] Render common sections',
        '',
        '## Notes',
        '',
        'Extra note preserved for readers.',
        '',
        '## Questions',
        '',
        '- [ ] Should this be editable later?',
        '',
        '## Findings',
        '',
        'A paragraph with [evidence](https://example.com).',
        '',
        '- A plain bullet',
        '- [x] A checked evidence item',
        '',
        '### Nested evidence',
        '',
        '```text',
        'proof',
        '```'
      ].join('\n'),
      metadata: {
        externalKey: 'JIRA-456'
      }
    });

    const editor = new EntityEditorProvider(vscode.Uri.file('/extension'));
    await editor.open('TASK-020');

    const editorPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;
    expect(editorPanel.webview.html).not.toContain('Markdown Body');
    expect(editorPanel.webview.html).toContain('Task content');
    expect(editorPanel.webview.html).not.toContain('Links JSON');
    expect(editorPanel.webview.html).toContain('Archive Task');
    expect(editorPanel.webview.html).toContain('class="card full compactMeta"');
    expect(editorPanel.webview.html).toContain('class="compactField" data-field="id"');
    expect(editorPanel.webview.html).toContain('class="compactField" data-field="status"');
    expect(editorPanel.webview.html).toContain('class="compactField" data-field="priority"');
    expect(editorPanel.webview.html).toContain('class="compactField" data-field="dueDate"');
    expect(editorPanel.webview.html).toContain('class="compactField" data-field="estimate"');
    expect(editorPanel.webview.html).toContain('name="title"');
    expect(editorPanel.webview.html).toContain('class="ticketHeading full"');
    expect(editorPanel.webview.html).toContain('class="tagChip"');
    expect(editorPanel.webview.html).toContain('data-remove-tag="reader-first"');
    expect(editorPanel.webview.html).toContain('aria-label="Add tag"');
    expect(editorPanel.webview.html.indexOf('class="card full compactMeta"'))
      .toBeLessThan(editorPanel.webview.html.indexOf('class="ticketHeading full"'));
    expect(editorPanel.webview.html.indexOf('class="ticketHeading full"'))
      .toBeLessThan(editorPanel.webview.html.indexOf('class="card full ticketContent"'));
    expect(editorPanel.webview.html).toContain('name="assignee"');
    expect(editorPanel.webview.html).toContain('name="epic"');
    expect(editorPanel.webview.html).toContain('data-help-context="editor"');
    expect(editorPanel.webview.html).toContain('Use the structured editor for safe metadata edits');
    expect(editorPanel.webview.html).toContain('Additional metadata');
    expect(editorPanel.webview.html).toContain('externalKey');
    expect(editorPanel.webview.html).toContain('JIRA-456');
    expect(editorPanel.webview.html).toContain('Markdown overview');
    expect(editorPanel.webview.html).not.toContain('Semantic inspection');
    expect(editorPanel.webview.html).not.toContain('Shared PlanFS content profile');
    expect(editorPanel.webview.html).toContain('Body intro.');
    expect(editorPanel.webview.html).toContain('Extra note preserved for readers.');
    expect(editorPanel.webview.html).toContain('Acceptance Criteria');
    expect(editorPanel.webview.html).toContain('Keep the body in Markdown');
    expect(editorPanel.webview.html).toContain('Questions');
    expect(editorPanel.webview.html).toContain('Findings');
    expect(editorPanel.webview.html).toContain('Relationships');
    expect(editorPanel.webview.html).toContain('Suggestions');
    expect(editorPanel.webview.html).toContain('renderSemantic(state.semantic)');
    expect(editorPanel.webview.html).toContain('data-checklist');
    expect(editorPanel.webview.html).toContain('A plain bullet');
    expect(editorPanel.webview.html).toContain('Open Markdown');

    await editorPanel.webview.postMessage({
      type: 'save',
      entity: {
        id: 'TASK-020',
        type: 'task',
        title: 'Structured body task edited',
        status: 'todo',
        priority: 'high'
      }
    });

    const repository = await loadRepository(firstRoot);
    expect(repository.tasks.get('TASK-020')?.title).toBe('Structured body task edited');
    expect(repository.tasks.get('TASK-020')?.metadata.externalKey).toBe('JIRA-456');
    expect(repository.tasks.get('TASK-020')?.tags).toEqual(['reader-first', 'ux']);
    expect(repository.tasks.get('TASK-020')?.links).toEqual({ docs: 'https://example.com/task-notes' });
    expect(repository.tasks.get('TASK-020')?.body).toContain('## Acceptance Criteria');
    expect(repository.tasks.get('TASK-020')?.body).toContain('Extra note preserved for readers.');
    expect(repository.tasks.get('TASK-020')?.body).toContain('### Nested evidence');
    expect(repository.tasks.get('TASK-020')?.body).toContain('```text\nproof\n```');
  });

  it('shows current dependencies with search and persists additions and removals', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);
    await saveEntity(firstRoot, createTaskTemplate('TASK-021', 'Searchable dependency target'));
    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-020', 'Dependency editor task'),
      dependsOn: ['TASK-001']
    });

    const editor = new EntityEditorProvider(vscode.Uri.file('/extension'));
    await editor.open('TASK-020');
    const editorPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;

    expect(editorPanel.webview.html).toContain('id="dependencyList"');
    expect(editorPanel.webview.html).toContain('id="dependencySearch"');
    expect(editorPanel.webview.html).toContain('Search by task ID or title');
    expect(editorPanel.webview.html).toContain('data-remove-dependency');
    expect(editorPanel.webview.html).toContain('data-add-dependency');
    expect(editorPanel.webview.html).not.toContain('data-dependency type="checkbox"');

    const task = (await loadRepository(firstRoot)).tasks.get('TASK-020');
    expect(task).toBeDefined();
    await editorPanel.webview.postMessage({
      type: 'save',
      entity: { ...task!, dependsOn: ['TASK-021'] }
    });

    expect((await loadRepository(firstRoot)).tasks.get('TASK-020')?.dependsOn).toEqual(['TASK-021']);
  });

  it('keeps checklist changes as a draft and safely saves criteria and questions to Markdown', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);
    const body = [
      'Reader-facing introduction.',
      '',
      '## Acceptance Criteria',
      '',
      '- Ordinary criterion to complete.',
      '',
      '## Questions',
      '',
      'Should this be completed?',
      '',
      '## Notes',
      '',
      'Unrelated Markdown remains byte-for-byte intact.'
    ].join('\n');
    await saveEntity(firstRoot, { ...createTaskTemplate('TASK-020', 'Checklist editor task'), body });

    const editor = new EntityEditorProvider(vscode.Uri.file('/extension'));
    await editor.open('TASK-020');
    const editorPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;
    const semanticMatch = editorPanel.webview.html.match(/\n {6}semantic: (.+),\n/);
    if (!semanticMatch?.[1]) throw new Error('Semantic payload not found in editor HTML');
    const initialSemantic = JSON.parse(semanticMatch[1]);
    const criterionRange = initialSemantic.inspection.semantic.criteria[0].range;

    await editorPanel.webview.postMessage({
      type: 'toggleChecklistItem',
      kind: 'criterion',
      start: criterionRange.start.offset,
      end: criterionRange.end.offset,
      checked: true
    });
    expect((await loadRepository(firstRoot)).tasks.get('TASK-020')?.body).toBe(body);

    const firstDraft = [...editorPanel.webview.postedMessages].reverse().find(message => (
      (message as { type?: string }).type === 'checklistDraft'
    )) as { body: string; semantic: typeof initialSemantic };
    expect(firstDraft.body).toContain('- [x] Ordinary criterion to complete.');
    const questionRange = firstDraft.semantic.inspection.semantic.questions[0].range;

    await editorPanel.webview.postMessage({
      type: 'toggleChecklistItem',
      kind: 'question',
      start: questionRange.start.offset,
      end: questionRange.end.offset,
      checked: true
    });
    const secondDraft = [...editorPanel.webview.postedMessages].reverse().find(message => (
      (message as { type?: string }).type === 'checklistDraft'
    )) as { body: string };
    expect(secondDraft.body).toContain('- [x] Should this be completed?');
    expect(secondDraft.body).toContain('## Notes\n\nUnrelated Markdown remains byte-for-byte intact.');

    const task = (await loadRepository(firstRoot)).tasks.get('TASK-020');
    expect(task).toBeDefined();
    await editorPanel.webview.postMessage({
      type: 'save',
      entity: { ...task!, body: secondDraft.body }
    });

    const savedBody = (await loadRepository(firstRoot)).tasks.get('TASK-020')?.body;
    expect(savedBody).toBe(secondDraft.body);
    expect(savedBody).toContain('- [x] Ordinary criterion to complete.');
    expect(savedBody).toContain('- [x] Should this be completed?');
  });

  it('renders and controls shared semantic inspection without mutating Markdown', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);
    await saveEntity(firstRoot, createTaskTemplate('TASK-999', 'Existing dependency target'));
    const body = [
      'Inspect semantic UI.',
      '',
      '## Acceptance Criteria',
      '',
      '- [x] Show completed criteria.',
      '- [ ] This should finish after TASK-999.',
      '- Preserve an ordinary criterion.',
      '',
      '## Findings',
      '',
      '- The shared parser preserves evidence.',
      '',
      '## Questions',
      '',
      '- Should this remain advisory?',
      '',
      '## Experiment Notes',
      '',
      'Custom content remains visible with raw <script>markup</script>. This deliberately long section preview exercises the collapsed summary treatment while preserving enough planning context for a reader to understand what the section contains before choosing to expand it and inspect the complete source-backed text.'
    ].join('\n');
    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-020', 'Semantic editor task'),
      dependsOn: ['TASK-001'],
      body
    });
    const before = await fs.readFile(
      path.join(firstRoot, '.planfs', 'tasks', 'TASK-020.md'),
      'utf-8'
    );
    const preferences = new PlanFSUiPreferences(new TestMemento());
    const editor = new EntityEditorProvider(vscode.Uri.file('/extension'), preferences);

    await editor.open('TASK-020');

    const editorPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;
    const renderedSemantic = renderSemanticMarkup(editorPanel.webview.html);
    expect(editorPanel.webview.html).toContain('"analysisEnabled":true');
    expect(editorPanel.webview.html).toContain('"checked":true');
    expect(editorPanel.webview.html).toContain('"checked":false');
    expect(editorPanel.webview.html).toContain('"checked":null');
    expect(editorPanel.webview.html).toContain('The shared parser preserves evidence.');
    expect(editorPanel.webview.html).toContain('Should this remain advisory?');
    expect(editorPanel.webview.html).toContain('Experiment Notes');
    expect(editorPanel.webview.html).toContain('\\u003cscript>markup\\u003c/script>');
    expect(editorPanel.webview.html).not.toContain('<script>markup</script>');
    expect(editorPanel.webview.html).toContain('analysis.relationship.metadata-missing');
    expect(editorPanel.webview.html).toContain('TASK-999');
    expect(editorPanel.webview.html).toContain('data-preview-suggestion');
    expect(editorPanel.webview.html).toContain('data-apply-suggestion');
    expect(editorPanel.webview.html).toContain('Why this suggestion?');
    expect(editorPanel.webview.html).toContain('append TASK-999 to dependsOn');
    expect(editorPanel.webview.html).toContain('Only your confirmation authorizes this edit.');
    expect(editorPanel.webview.html).toContain('"application":null');
    expect(editorPanel.webview.html).toContain('data-dismiss-suggestion');
    expect(editorPanel.webview.html).toContain('data-source-start');
    expect(editorPanel.webview.html).toContain('Mentioned as');
    expect(editorPanel.webview.html).toContain('class="semanticProgress"');
    expect(editorPanel.webview.html).toContain('<progress value=');
    expect(editorPanel.webview.html).toContain('checkable acceptance criteria completed');
    expect(editorPanel.webview.html).toContain('renderRelationships(inspection.entity.type, relationships)');
    expect(editorPanel.webview.html).toContain("entityType === 'task'");
    expect(editorPanel.webview.html).toContain("entityType === 'decision'");
    expect(editorPanel.webview.html).toContain('class="semanticGroup semanticDisclosure"');
    expect(editorPanel.webview.html).toContain("if (!entries.length) return '';");
    expect(editorPanel.webview.html).toContain("if (!count) return '';");
    expect(editorPanel.webview.html).toContain('class="semanticGroup orderedSections"');
    expect(editorPanel.webview.html).toContain('class="orderedSectionText"');
    expect(editorPanel.webview.html).toContain('.semanticItem.checked');
    expect(editorPanel.webview.html).toContain('.semanticItem.unchecked');
    expect(editorPanel.webview.html).toContain('.semanticItem.uncheckable');
    expect(editorPanel.webview.html).toContain('semanticDiagnostic.warning');
    expect(editorPanel.webview.html).toContain('semanticDiagnostic.error');
    expect(editorPanel.webview.html).toContain('semanticDiagnostic.info');
    expect(renderedSemantic).toContain('<progress value="1" max="3"');
    expect(renderedSemantic).toContain('aria-label="1 of 3 checkable acceptance criteria completed"');
    expect(renderedSemantic).toContain('Relationships');
    expect(renderedSemantic).toContain('<section class="ticketPreamble">');
    expect(renderedSemantic).toContain('<h3>Overview</h3>');
    expect(renderedSemantic).toContain('Inspect semantic UI.');
    expect(renderedSemantic).toContain('Depends on');
    expect(renderedSemantic).not.toContain('Supersedes');
    expect(renderedSemantic).toContain('<details class="semanticGroup semanticDisclosure"');
    expect(renderedSemantic).toContain('<section class="semanticGroup orderedSections">');
    expect(renderedSemantic).toContain('Ticket details');
    expect(renderedSemantic).toContain('References in text');
    expect(renderedSemantic).toContain('Content notices');
    expect(renderedSemantic).toContain('orderedSectionText');
    expect(renderedSemantic).not.toContain('Expand preview');

    selectPlanFSWorkspaceFolder(secondFolder);
    await editorPanel.webview.postMessage({
      type: 'openSemanticSource',
      start: body.indexOf('The shared parser'),
      end: body.indexOf('The shared parser') + 'The shared parser'.length
    });
    expect(vscode.workspace.openTextDocument).toHaveBeenLastCalledWith(
      path.join(firstRoot, '.planfs', 'tasks', 'TASK-020.md')
    );
    expect(vscode.window.showTextDocument).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        preview: false,
        selection: expect.objectContaining({
          start: expect.objectContaining({ line: expect.any(Number), character: expect.any(Number) })
        })
      })
    );

    const suggestionKey = 'TASK-020:analysis.relationship.metadata-missing:TASK-999';
    jest.mocked(vscode.window.showInformationMessage).mockResolvedValueOnce('Open source' as never);
    await editorPanel.webview.postMessage({
      type: 'previewSemanticSuggestion',
      key: suggestionKey
    });
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining('Preview only — dependsOn: TASK-999'),
      { modal: true },
      'Open source'
    );

    await editorPanel.webview.postMessage({
      type: 'dismissSemanticSuggestion',
      key: suggestionKey
    });
    expect(editorPanel.webview.postedMessages).toContainEqual(expect.objectContaining({
      type: 'updateSemantic',
      semantic: expect.objectContaining({ suppressedCount: 1 })
    }));
    const dismissedUpdate = [...editorPanel.webview.postedMessages]
      .reverse()
      .find(message => (message as { type?: string }).type === 'updateSemantic') as {
        semantic: { suggestions: Array<{ key: string }> };
      };
    expect(dismissedUpdate.semantic.suggestions.map(suggestion => suggestion.key)).not.toContain(
      suggestionKey
    );

    await editorPanel.webview.postMessage({ type: 'restoreSemanticSuggestions' });
    expect(editorPanel.webview.postedMessages).toContainEqual(expect.objectContaining({
      type: 'updateSemantic',
      semantic: expect.objectContaining({
        suggestions: expect.arrayContaining([expect.objectContaining({ key: suggestionKey })]),
        suppressedCount: 0
      })
    }));

    await editorPanel.webview.postMessage({
      type: 'toggleSemanticAnalysis',
      enabled: false
    });
    expect(editorPanel.webview.postedMessages).toContainEqual(expect.objectContaining({
      type: 'updateSemantic',
      semantic: expect.objectContaining({
        analysisEnabled: false,
        suggestions: [],
        inspection: expect.objectContaining({ analysis: null })
      })
    }));
    expect(await fs.readFile(
      path.join(firstRoot, '.planfs', 'tasks', 'TASK-020.md'),
      'utf-8'
    )).toBe(before);

    await editorPanel.webview.postMessage({ type: 'toggleSemanticAnalysis', enabled: true });
    await editorPanel.webview.postMessage({ type: 'draftState', dirty: true });
    await editorPanel.webview.postMessage({
      type: 'applySemanticSuggestion',
      key: suggestionKey
    });
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      'Save or reload your current draft before applying a suggestion.'
    );
    expect((await loadRepository(firstRoot)).tasks.get('TASK-020')?.dependsOn).toEqual(['TASK-001']);

    await editorPanel.webview.postMessage({ type: 'draftState', dirty: false });
    const changedOnDisk = (await loadRepository(firstRoot)).tasks.get('TASK-020');
    expect(changedOnDisk).toBeDefined();
    await saveEntity(firstRoot, { ...changedOnDisk!, updatedAt: '2030-01-01T00:00:00.000Z' });
    await editorPanel.webview.postMessage({ type: 'applySemanticSuggestion', key: suggestionKey });
    expect(editorPanel.webview.postedMessages).toContainEqual(expect.objectContaining({
      type: 'conflict',
      entityId: 'TASK-020',
      reason: 'changed'
    }));
    expect((await loadRepository(firstRoot)).tasks.get('TASK-020')?.dependsOn).toEqual(['TASK-001']);
    await editorPanel.webview.postMessage({ type: 'reload' });

    jest.mocked(vscode.window.showWarningMessage).mockReset().mockResolvedValueOnce('Apply metadata change' as never);
    await editorPanel.webview.postMessage({
      type: 'applySemanticSuggestion',
      key: suggestionKey
    });
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('Proposed authoritative change: append TASK-999 to dependsOn'),
      { modal: true },
      'Apply metadata change',
      'Open source'
    );
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    const applied = (await loadRepository(firstRoot)).tasks.get('TASK-020');
    expect(applied?.dependsOn).toEqual(['TASK-001', 'TASK-999']);
    expect(applied?.body).toBe(body);
    expect(editorPanel.webview.postedMessages).toContainEqual(expect.objectContaining({ type: 'saved' }));
  });

  it('suppresses empty semantic detail and renders entity-specific relationships', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);
    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-023', 'Focused semantic task'),
      body: [
        'A focused task description.',
        '',
        '## Acceptance Criteria',
        '',
        '- [ ] Keep the semantic view concise.'
      ].join('\n')
    });

    const editor = new EntityEditorProvider(vscode.Uri.file('/extension'));
    await editor.open('TASK-023');
    let editorPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;
    let renderedSemantic = renderSemanticMarkup(editorPanel.webview.html);

    expect(renderedSemantic).toContain('Depends on');
    expect(renderedSemantic).toContain('Epic');
    expect(renderedSemantic).toContain('Milestone');
    expect(renderedSemantic).not.toContain('Supersedes');
    expect(renderedSemantic).not.toContain('>Findings<');
    expect(renderedSemantic).not.toContain('>Questions<');
    expect(renderedSemantic).not.toContain('References in text');
    expect(renderedSemantic).not.toContain('Content notices');

    await saveEntity(firstRoot, {
      ...createDecisionTemplate('DECISION-semantic-visuals', 'Semantic visual policy'),
      supersedes: 'DECISION-older',
      body: [
        '## Context',
        '',
        'Semantic state needs a clear hierarchy.',
        '',
        '## Decision',
        '',
        'Use theme-safe disclosure controls.'
      ].join('\n')
    });
    await editor.open('DECISION-semantic-visuals');
    editorPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[1].value;
    renderedSemantic = renderSemanticMarkup(editorPanel.webview.html);

    expect(renderedSemantic).toContain('Supersedes');
    expect(renderedSemantic).toContain('Superseded by');
    expect(renderedSemantic).not.toContain('Depends on');
    expect(renderedSemantic).not.toContain('>Epic<');
    expect(renderedSemantic).not.toContain('>Milestone<');
  });

  it('keeps editor documents stable on refresh and refuses stale structured saves', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);
    const initial = { ...createTaskTemplate('TASK-conflict', 'Original title'), updatedAt: '2026-01-01T00:00:00Z' };
    await saveEntity(firstRoot, initial);

    const editor = new EntityEditorProvider(vscode.Uri.file('/extension'));
    await editor.open(initial.id);
    const editorPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;
    const document = editorPanel.webview.html;

    await editor.refresh();
    expect(editorPanel.webview.html).toBe(document);
    expect(editorPanel.webview.postedMessages).toContainEqual(expect.objectContaining({ type: 'updateEditor' }));

    await saveEntity(firstRoot, { ...initial, title: 'Changed on disk', updatedAt: '2026-01-02T00:00:00Z' });
    await editorPanel.webview.postMessage({ type: 'draftState', dirty: true });
    await editor.refresh();
    expect(editorPanel.webview.postedMessages).toContainEqual(expect.objectContaining({ type: 'conflict', reason: 'changed' }));

    await editorPanel.webview.postMessage({
      type: 'save',
      entity: { ...initial, title: 'Stale editor title' }
    });
    const repository = await loadRepository(firstRoot);
    expect(repository.tasks.get(initial.id)?.title).toBe('Changed on disk');
  });

  it('opens recoverable malformed tasks in the structured editor with diagnostics', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);

    await fs.writeFile(
      path.join(firstRoot, '.planfs', 'tasks', 'TASK-019.md'),
      [
        '---',
        'invalid: [yaml: content',
        '---',
        '',
        'Malformed task body'
      ].join('\n')
    );

    const editor = new EntityEditorProvider(vscode.Uri.file('/extension'));
    await editor.open('TASK-019');

    const editorPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;
    expect(editorPanel.webview.html).toContain('TASK-019');
    expect(editorPanel.webview.html).toContain('File Diagnostics');
    expect(editorPanel.webview.html).toContain('Failed to parse YAML frontmatter');
    expect(editorPanel.webview.html).toContain('Missing required field &#39;title&#39;');
    expect(editorPanel.webview.html).toContain('Malformed task body');
  });

  it('renders backlog readiness blockers and refreshes them after saving task metadata', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);

    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-021', 'Needs backlog review'),
      body: 'This task has enough detail.',
      updatedAt: '2026-01-01T00:00:00Z'
    });

    const editor = new EntityEditorProvider(vscode.Uri.file('/extension'));
    await editor.open('TASK-021');

    const editorPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;
    expect(editorPanel.webview.html).toContain('Backlog Readiness');
    expect(editorPanel.webview.html).toContain('Missing priority');
    expect(editorPanel.webview.html).toContain('No updates in 60 days');
    expect(editorPanel.webview.html).not.toContain('Backlog readiness is separate from workflow status');
    expect(editorPanel.webview.html).not.toContain('todo, in-progress, review, or done');

    await editorPanel.webview.postMessage({
      type: 'save',
      entity: {
        id: 'TASK-021',
        type: 'task',
        title: 'Needs backlog review',
        status: 'todo',
        priority: 'high'
      }
    });

    expect(editorPanel.webview.postedMessages).toContainEqual(expect.objectContaining({
      type: 'saved',
      payload: expect.objectContaining({ backlogReadiness: expect.objectContaining({ needsReview: false }) })
    }));
  });

  it('hides backlog readiness details for fully ready tasks', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);

    await saveEntity(firstRoot, {
      ...createTaskTemplate('TASK-022', 'Ready backlog task'),
      priority: 'medium',
      body: 'Ready body content.',
      updatedAt: new Date().toISOString()
    });

    const editor = new EntityEditorProvider(vscode.Uri.file('/extension'));
    await editor.open('TASK-022');

    const editorPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;
    expect(editorPanel.webview.html).not.toContain('Backlog Readiness');
    expect(editorPanel.webview.html).not.toContain('No backlog review blockers remain.');
    expect(editorPanel.webview.html).not.toContain('Needs review can come from missing body content');
  });

  it('archives tasks from the structured editor', async () => {
    selectPlanFSWorkspaceFolder(firstFolder);

    await saveEntity(firstRoot, createTaskTemplate('TASK-030', 'Editor archived task'));

    const editor = new EntityEditorProvider(vscode.Uri.file('/extension'));
    await editor.open('TASK-030');

    const editorPanel = jest.mocked(vscode.window.createWebviewPanel).mock.results[0].value;
    expect(editorPanel.webview.html).toContain('Archive Task');
    jest.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce('Archive' as never);
    jest.mocked(vscode.window.showQuickPick).mockResolvedValueOnce({ value: 'deferred' } as never);

    await editorPanel.webview.postMessage({
      type: 'archiveEntity'
    });

    const repository = await loadRepository(firstRoot);
    expect(repository.tasks.has('TASK-030')).toBe(false);
    expect(repository.archivedTasks?.has('TASK-030')).toBe(true);
    expect(editorPanel.webview.html).toContain('Archived TASK-030');
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith('Archived TASK-030');
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('planfs.refreshExplorer');
  });
});

function renderSemanticMarkup(webviewHtml: string): string {
  const semanticMatch = webviewHtml.match(/\n {6}semantic: (.+),\n/);
  if (!semanticMatch?.[1]) throw new Error('Semantic payload not found in editor HTML');
  const semantic = JSON.parse(semanticMatch[1]);
  const start = webviewHtml.indexOf('function renderSemantic(semantic)');
  const end = webviewHtml.lastIndexOf('renderSemantic(state.semantic);');
  if (start < 0 || end < 0) throw new Error('Semantic renderer not found in editor HTML');
  const rendererSource = webviewHtml.slice(start, end);
  const container = { innerHTML: '', querySelectorAll: () => [] };
  const documentStub = {
    getElementById: (id: string) => id === 'semanticContent' ? container : null
  };
  const execute = new Function(
    'document',
    'vscode',
    'semantic',
    'state',
    `${rendererSource}\nrenderSemantic(semantic);\nreturn document.getElementById('semanticContent').innerHTML;`
  ) as (documentValue: unknown, vscodeValue: unknown, semanticValue: unknown, stateValue: unknown) => string;
  return execute(documentStub, { postMessage: () => undefined }, semantic, { checklistPending: false });
}

async function initializeGitIdentity(rootPath: string): Promise<void> {
  await execFileAsync('git', ['init'], { cwd: rootPath });
  await execFileAsync('git', ['config', 'user.name', 'PlanFS Test'], { cwd: rootPath });
  await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: rootPath });
}
