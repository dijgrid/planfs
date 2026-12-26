/**
 * Git helper commands
 */

import {
  suggestCommitMessage,
  validateCommitMessage,
  validateCommitRange
} from 'planfs-core';
import type { CommitRangeValidationResult } from 'planfs-core';

/** Keeps text output within the last 40 lines that a gate or CI log may show. */
const MAX_LISTED_FAILURES = 20;

export type GitAction = 'commit-message' | 'validate-message' | 'validate-commits';

export interface GitCommandOptions {
  base?: string;
  format?: 'text' | 'json';
}

export async function gitCommand(
  rootPath: string,
  action: GitAction,
  message: string | undefined,
  options: GitCommandOptions
): Promise<number> {
  if (action === 'validate-commits') {
    return validateCommitsCommand(rootPath, message, options);
  }

  try {
    if (action === 'commit-message') {
      const suggestion = await suggestCommitMessage(rootPath, {
        baseRef: options.base
      });

      if (options.format === 'json') {
        console.log(JSON.stringify(suggestion, null, 2));
      } else {
        console.log(suggestion.message);
      }

      return 0;
    }

    if (!message) {
      console.error('Error: commit message is required');
      return 1;
    }

    const result = await validateCommitMessage(rootPath, message);

    if (options.format === 'json') {
      console.log(JSON.stringify(result, null, 2));
    } else if (result.valid) {
      console.log('Commit message task references are valid.');
      for (const warning of result.warnings) {
        console.log(`Warning: ${warning}`);
      }
    } else {
      console.log(
        `Commit message references missing task IDs: ${result.missingTaskIds.join(', ')}`
      );
    }

    return result.valid ? 0 : 1;
  } catch (error) {
    console.error(
      'Error:',
      error instanceof Error ? error.message : String(error)
    );
    return 1;
  }
}

/**
 * Exit codes: 0 when every commit passes, 1 when a commit fails, and 2 when
 * the range could not be checked.
 */
async function validateCommitsCommand(
  rootPath: string,
  range: string | undefined,
  options: GitCommandOptions
): Promise<number> {
  try {
    const result = await validateCommitRange(rootPath, range ?? '');
    if (options.format === 'json') {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(formatCommitRangeResult(result));
    }
    return result.valid ? 0 : 1;
  } catch (error) {
    console.error('Error:', error instanceof Error ? error.message : String(error));
    return 2;
  }
}

function formatCommitRangeResult(result: CommitRangeValidationResult): string {
  const { base, checkedCommits, failures } = result;
  if (checkedCommits === 0) {
    return 'No commits to check.';
  }
  if (result.valid) {
    return `All commits name an open PlanFS task (${checkedCommits} checked).`;
  }

  const lines = [`PlanFS: ${failures.length} of ${checkedCommits} commits failed. Every commit message must name an open task.`, ''];
  for (const failure of failures.slice(0, MAX_LISTED_FAILURES)) {
    const subject = failure.subject.length > 60 ? `${failure.subject.slice(0, 57)}...` : failure.subject;
    lines.push(`  ${failure.commit.slice(0, 10)} "${subject}": ${failure.message}`);
  }
  if (failures.length > MAX_LISTED_FAILURES) {
    lines.push(`  ...and ${failures.length - MAX_LISTED_FAILURES} more. Add --format json to list them all.`);
  }

  const shortBase = base?.slice(0, 10);
  lines.push(
    '',
    'To fix:',
    '1. Pick the task each commit belongs to: planfs list tasks',
    '   If none fits, run planfs create task --title "..." and commit the new file with this work.',
    '   A task that was done or archived before these commits does not count, even if they reopen it.',
    '2. Put its ID in the commit message, for example "TASK-123: what changed".',
    '   Latest commit: git commit --amend',
    `   Older commits: git rebase -i ${shortBase ?? '--root'}, and mark each one as reword`,
    `3. Check again: planfs git validate-commits ${shortBase ? `${shortBase}..HEAD` : 'HEAD'}`
  );
  return lines.join('\n');
}
