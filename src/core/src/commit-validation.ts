/**
 * Strict commit validation: every commit in a range must name an open task.
 *
 * Everything is read from Git objects, never from the working tree, so the
 * result depends only on the commits being checked.
 */

import { execFile } from 'child_process';
import { getIdFromFilename, loadEntity } from './loader';
import { extractTaskIds } from './git';
import { parseFrontmatter } from './parser';
import { Task, TaskStatus } from './types';

const OPEN_STATUSES: ReadonlySet<TaskStatus> = new Set<TaskStatus>(['todo', 'in-progress', 'review']);
const TASK_DIRECTORIES = ['.planfs/tasks', '.planfs/archive/tasks'];

export type CommitValidationReason =
  | 'no-task'
  | 'unknown-task'
  | 'closed-task'
  | 'unreadable-task';

export interface CommitValidationFailure {
  commit: string;
  subject: string;
  reason: CommitValidationReason;
  /** The task IDs that caused the failure; empty for `no-task`. */
  taskIds: string[];
  message: string;
}

export interface CommitRangeValidationResult {
  valid: boolean;
  /** Absent when the range is a single commit, meaning its whole history. */
  base?: string;
  head: string;
  checkedCommits: number;
  failures: CommitValidationFailure[];
}

type TaskState = 'open' | 'closed' | 'unreadable';

interface RangeCommit {
  hash: string;
  parents: string[];
  message: string;
}

/**
 * Check every commit in `<base>..<head>`, or the whole history of `<head>`.
 *
 * A commit passes when all the task IDs in its message exist and at least one
 * is open. A task is open when it was open at the base, or when the range
 * creates it, so a commit that finishes a task can also mark it done.
 *
 * Merge commits are exempt unless they contain changes that none of their
 * parents have, because the commits they bring in are checked individually.
 *
 * Throws when the range cannot be checked at all.
 */
export async function validateCommitRange(
  rootPath: string,
  range: string
): Promise<CommitRangeValidationResult> {
  const revisions = parseRange(range);
  const shallow = await git(rootPath, ['rev-parse', '--is-shallow-repository']);
  if (shallow.toString().trim() === 'true') {
    throw new Error('Cannot check commits in a shallow clone, because some may be missing. Run git fetch --unshallow first.');
  }

  const base = revisions.base === undefined
    ? undefined
    : await resolveCommit(rootPath, revisions.base);
  const head = await resolveCommit(rootPath, revisions.head);
  const commits = await listCommits(rootPath, base, head);
  const tasks = await loadTaskStates(rootPath, base, head);
  const failures: CommitValidationFailure[] = [];

  for (const commit of commits) {
    const problem = findProblem(commit.message, tasks);
    if (!problem) {
      continue;
    }
    const isMerge = commit.parents.length > 1;
    if (isMerge && !await mergeHasOwnChanges(rootPath, commit.hash)) {
      continue;
    }
    failures.push({
      commit: commit.hash,
      subject: commit.message.split('\n', 1)[0] ?? '',
      ...problem,
      message: isMerge
        ? `${problem.message} (this merge has changes of its own, so it needs a task)`
        : problem.message
    });
  }

  return {
    valid: failures.length === 0,
    ...(base === undefined ? {} : { base }),
    head,
    checkedCommits: commits.length,
    failures
  };
}

function parseRange(range: string): { base?: string; head: string } {
  const value = range.trim();
  if (!value || /\s|\.\.\./.test(value) || /^[-^]/.test(value)) {
    throw new Error(`Invalid commit range '${range}'. Use <base>..<head>, or a single commit to check its whole history.`);
  }

  const separator = value.indexOf('..');
  if (separator === -1) {
    return { head: value };
  }

  // Git reads a missing side as HEAD, which could silently check nothing.
  const base = value.slice(0, separator);
  const head = value.slice(separator + 2);
  if (!base || !head) {
    throw new Error(`Commit range '${range}' is missing one side. Use <base>..<head>, or a single commit to check its whole history.`);
  }
  return { base, head };
}

async function resolveCommit(rootPath: string, revision: string): Promise<string> {
  try {
    const output = await git(rootPath, ['rev-parse', '--verify', '--quiet', `${revision}^{commit}`]);
    return output.toString().trim();
  } catch {
    throw new Error(`Cannot find commit '${revision}' in this repository.`);
  }
}

async function listCommits(
  rootPath: string,
  base: string | undefined,
  head: string
): Promise<RangeCommit[]> {
  const output = await git(rootPath, [
    'log',
    '-z',
    '--reverse',
    '--topo-order',
    '--no-show-signature',
    '--no-color',
    '--encoding=UTF-8',
    '--format=%H%n%P%n%B',
    base === undefined ? head : `${base}..${head}`,
    '--'
  ]);

  return output.toString('utf8').split('\0').filter(Boolean).map(record => {
    const [hash = '', parents = '', ...message] = record.split('\n');
    return {
      hash,
      parents: parents.split(' ').filter(Boolean),
      message: message.join('\n').trim()
    };
  });
}

async function loadTaskStates(
  rootPath: string,
  base: string | undefined,
  head: string
): Promise<Map<string, TaskState>> {
  const atBase = base === undefined
    ? new Map<string, TaskState>()
    : await loadTasksAt(rootPath, base, false);
  const atHead = await loadTasksAt(rootPath, head, true);
  // The state at the base wins, so reopening a task in the range has no effect.
  return new Map([...atHead, ...atBase]);
}

/**
 * Read the state of every task in a commit. `created` treats every readable
 * task as open, which is how tasks that the range creates are counted.
 */
async function loadTasksAt(
  rootPath: string,
  commit: string,
  created: boolean
): Promise<Map<string, TaskState>> {
  const listing = await git(rootPath, ['ls-tree', '-r', '-z', commit, '--', ...TASK_DIRECTORIES]);
  const files = listing.toString('utf8').split('\0').flatMap(entry => {
    const match = /^\d+ blob ([0-9a-f]+)\t(.+\.md)$/.exec(entry);
    return match?.[1] && match[2] ? [{ objectId: match[1], path: match[2] }] : [];
  });
  const contents = await readBlobs(rootPath, files.map(file => file.objectId));
  const states = new Map<string, TaskState>();

  files.forEach((file, index) => {
    const { id, state } = readTask(file.path, contents[index] ?? '', created);
    // An archived copy must not hide an active task with the same ID.
    if (states.get(id) !== 'open') {
      states.set(id, state);
    }
  });
  return states;
}

function readTask(
  filePath: string,
  content: string,
  created: boolean
): { id: string; state: TaskState } {
  const name = filePath.slice(filePath.lastIndexOf('/') + 1);
  try {
    parseFrontmatter(content);
  } catch {
    // Tolerant loading would report a default status of todo here.
    return { id: getIdFromFilename(name).toUpperCase(), state: 'unreadable' };
  }

  const archived = filePath.includes('.planfs/archive/');
  const task = loadEntity({ path: filePath, name, type: 'task', archived }, content, { tolerant: true }) as Task;
  const open = created || (!archived && OPEN_STATUSES.has(task.status));
  return { id: task.id.toUpperCase(), state: open ? 'open' : 'closed' };
}

async function readBlobs(rootPath: string, objectIds: string[]): Promise<string[]> {
  if (objectIds.length === 0) {
    return [];
  }

  const output = await git(rootPath, ['cat-file', '--batch'], `${objectIds.join('\n')}\n`);
  const contents: string[] = [];
  let offset = 0;
  for (const objectId of objectIds) {
    // Each object is "<id> <type> <size>\n<content>\n".
    const headerEnd = output.indexOf('\n', offset);
    const size = Number(output.toString('utf8', offset, headerEnd).split(' ')[2]);
    if (headerEnd === -1 || !Number.isInteger(size)) {
      throw new Error(`Cannot read Git object ${objectId}.`);
    }
    contents.push(output.toString('utf8', headerEnd + 1, headerEnd + 1 + size));
    offset = headerEnd + 1 + size + 1;
  }
  return contents;
}

function findProblem(
  message: string,
  tasks: Map<string, TaskState>
): Pick<CommitValidationFailure, 'reason' | 'taskIds' | 'message'> | undefined {
  const taskIds = extractTaskIds(message);
  if (taskIds.length === 0) {
    return { reason: 'no-task', taskIds, message: 'names no task' };
  }

  const unknown = taskIds.filter(id => !tasks.has(id));
  if (unknown.length > 0) {
    return { reason: 'unknown-task', taskIds: unknown, message: `${unknown.join(', ')} not found` };
  }

  if (taskIds.some(id => tasks.get(id) === 'open')) {
    return undefined;
  }

  const unreadable = taskIds.filter(id => tasks.get(id) === 'unreadable');
  if (unreadable.length > 0) {
    return { reason: 'unreadable-task', taskIds: unreadable, message: `${unreadable.join(', ')} has invalid YAML frontmatter` };
  }
  return { reason: 'closed-task', taskIds, message: `${taskIds.join(', ')} already done or archived` };
}

/** A dense combined diff shows only content that differs from every parent. */
async function mergeHasOwnChanges(rootPath: string, commit: string): Promise<boolean> {
  const output = await git(rootPath, [
    'diff-tree', '--cc', '--no-commit-id', '--no-ext-diff', '--no-textconv', commit
  ]);
  return output.length > 0;
}

function git(rootPath: string, args: string[], input?: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      args,
      { cwd: rootPath, maxBuffer: Infinity, encoding: 'buffer' },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr.toString().trim() || error.message));
        } else {
          resolve(stdout);
        }
      }
    );
    // A Git process that exits early closes its input; its exit code reports why.
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(input);
  });
}
