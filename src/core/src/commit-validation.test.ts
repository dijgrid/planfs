import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { validateCommitRange } from './commit-validation';

const execFileAsync = promisify(execFile);

describe('validateCommitRange', () => {
  let rootPath: string;
  let base: string;

  beforeEach(async () => {
    rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'planfs-commits-'));
    await git('init');
    await git('config', 'user.email', 'test@example.com');
    await git('config', 'user.name', 'PlanFS Test');
    await git('config', 'commit.gpgsign', 'false');
    await git('checkout', '-b', 'main');
    await writeTask('TASK-001', 'todo');
    await writeTask('TASK-002', 'done');
    await writeTask('TASK-003', 'todo', 'archive/tasks');
    await writeTask('TASK-004', 'review');
    base = await commit('TASK-001: initial plan');
  });

  afterEach(async () => {
    await fs.rm(rootPath, { recursive: true, force: true });
  });

  it('accepts commits that name an open task anywhere in the message', async () => {
    await commit('TASK-001: subject');
    await commit('subject only\n\nRefs: task-004');

    await expect(check()).resolves.toMatchObject({ valid: true, base, checkedCommits: 2, failures: [] });
  });

  it('reports each failing commit, oldest first, with its reason', async () => {
    const none = await commit('no task here');
    await commit('TASK-001: fine');
    const unknown = await commit('TASK-999: typo');
    const done = await commit('TASK-002: already done');
    const archived = await commit('TASK-003: archived');

    const result = await check();
    expect(result.valid).toBe(false);
    expect(result.checkedCommits).toBe(5);
    expect(result.failures).toEqual([
      expect.objectContaining({ commit: none, subject: 'no task here', reason: 'no-task', taskIds: [] }),
      expect.objectContaining({ commit: unknown, reason: 'unknown-task', taskIds: ['TASK-999'] }),
      expect.objectContaining({ commit: done, reason: 'closed-task', taskIds: ['TASK-002'] }),
      expect.objectContaining({ commit: archived, reason: 'closed-task', taskIds: ['TASK-003'] })
    ]);
  });

  it('allows a closed task as context, but never an unknown one', async () => {
    await commit('TASK-001: follow up on TASK-002');
    await commit('TASK-001: follow up on TASK-999');

    expect((await check()).failures).toEqual([
      expect.objectContaining({ reason: 'unknown-task', taskIds: ['TASK-999'] })
    ]);
  });

  it('lets a range finish, archive, or create the task it names', async () => {
    await writeTask('TASK-001', 'done');
    await commit('TASK-001: finish');
    await fs.rm(taskPath('TASK-004'));
    await writeTask('TASK-004', 'done', 'archive/tasks');
    await commit('TASK-004: finish and archive');
    await writeTask('TASK-005', 'done');
    await commit('TASK-005: create and finish');

    await expect(check()).resolves.toMatchObject({ valid: true, checkedCommits: 3 });
  });

  it('does not count a task that the range reopens', async () => {
    await writeTask('TASK-002', 'todo');
    await commit('TASK-002: reopen');

    expect((await check()).failures).toEqual([
      expect.objectContaining({ reason: 'closed-task', taskIds: ['TASK-002'] })
    ]);
  });

  it('does not count uncommitted tasks', async () => {
    await commit('TASK-005: forgot to commit the task');
    await writeTask('TASK-005', 'todo');

    expect((await check()).failures).toEqual([
      expect.objectContaining({ reason: 'unknown-task', taskIds: ['TASK-005'] })
    ]);
  });

  it('does not assume that a task with broken frontmatter is open', async () => {
    await fs.writeFile(taskPath('TASK-005'), '---\nid: TASK-005\nstatus: [done\n---\n', 'utf-8');
    await commit('TASK-005: broken');

    expect((await check()).failures).toEqual([
      expect.objectContaining({ reason: 'unreadable-task', taskIds: ['TASK-005'] })
    ]);
  });

  it('checks the whole history when given a single commit', async () => {
    await commit('TASK-002: any task in the history counts');
    await expect(validateCommitRange(rootPath, 'HEAD')).resolves.toMatchObject({ valid: true, checkedCommits: 2 });

    const bad = await commit('no task');
    const result = await validateCommitRange(rootPath, 'HEAD');
    expect(result.base).toBeUndefined();
    expect(result.checkedCommits).toBe(3);
    expect(result.failures.map(failure => failure.commit)).toEqual([bad]);
  });

  it('accepts an empty range', async () => {
    await expect(check()).resolves.toMatchObject({ valid: true, checkedCommits: 0 });
  });

  it('exempts a clean merge but still checks the commits it brings in', async () => {
    await writeLines('one', 'b', 'c', 'd', 'e', 'f', 'g', 'h');
    await commit('TASK-001: lines');
    await git('checkout', '-b', 'topic');
    await writeLines('one', 'b', 'c', 'd', 'e', 'f', 'g', 'topic');
    const bad = await commit('topic work without a task');
    await git('checkout', 'main');
    await writeLines('main', 'b', 'c', 'd', 'e', 'f', 'g', 'h');
    await commit('TASK-001: main work');
    await git('merge', '--no-ff', '-m', 'Merge topic', 'topic');

    const result = await check();
    expect(result.checkedCommits).toBe(4);
    expect(result.failures.map(failure => failure.commit)).toEqual([bad]);
  });

  it('requires a task on a merge that has changes of its own', async () => {
    await git('checkout', '-b', 'topic');
    await commit('TASK-001: topic work');
    await git('checkout', 'main');
    await git('merge', '--no-ff', '--no-commit', 'topic');
    await fs.writeFile(path.join(rootPath, 'smuggled.txt'), 'extra\n', 'utf-8');
    const merge = await commit('Merge topic');

    expect((await check()).failures).toEqual([
      expect.objectContaining({ commit: merge, reason: 'no-task' })
    ]);

    await git('commit', '--amend', '-m', 'TASK-001: merge topic and add a file');
    await expect(check()).resolves.toMatchObject({ valid: true });
  });

  it.each(['', '  ', '..HEAD', 'HEAD..', 'HEAD...HEAD', '^HEAD', '--all', 'HEAD HEAD'])(
    'rejects the malformed range %p',
    async range => {
      await expect(validateCommitRange(rootPath, range)).rejects.toThrow(/range/);
    }
  );

  it('rejects a commit that does not exist', async () => {
    await expect(validateCommitRange(rootPath, 'missing..HEAD')).rejects.toThrow("Cannot find commit 'missing'");
  });

  it('refuses to check a shallow clone', async () => {
    await commit('TASK-001: second');
    const clone = path.join(rootPath, 'shallow');
    await git('clone', '--depth', '1', `file://${rootPath}`, clone);
    await expect(validateCommitRange(clone, 'HEAD')).rejects.toThrow('shallow clone');
  });

  function check() {
    return validateCommitRange(rootPath, `${base}..HEAD`);
  }

  function taskPath(id: string, directory = 'tasks'): string {
    return path.join(rootPath, '.planfs', directory, `${id}.md`);
  }

  async function writeTask(id: string, status: string, directory = 'tasks'): Promise<void> {
    await fs.mkdir(path.dirname(taskPath(id, directory)), { recursive: true });
    await fs.writeFile(
      taskPath(id, directory),
      `---\nid: ${id}\ntitle: Täsk ${id}\nstatus: ${status}\n---\n\nBody.\n`,
      'utf-8'
    );
  }

  async function writeLines(...lines: string[]): Promise<void> {
    await fs.writeFile(path.join(rootPath, 'lines.txt'), `${lines.join('\n')}\n`, 'utf-8');
  }

  async function commit(message: string): Promise<string> {
    await git('add', '.');
    await git('commit', '--allow-empty', '-m', message);
    return git('rev-parse', 'HEAD');
  }

  async function git(...args: string[]): Promise<string> {
    const { stdout } = await execFileAsync('git', args, { cwd: rootPath });
    return stdout.trim();
  }
});
