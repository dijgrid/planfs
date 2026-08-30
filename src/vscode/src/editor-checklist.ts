/**
 * Safe, range-bounded Markdown checklist edits used by the structured editor.
 */

export type EditorChecklistKind = 'criterion' | 'question';

export interface EditorChecklistRange {
  start: number;
  end: number;
}

export function updateChecklistItem(
  body: string,
  range: EditorChecklistRange,
  checked: boolean,
  kind: EditorChecklistKind
): string {
  const { start, end } = range;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > body.length) {
    throw new Error('The checklist item source range is no longer valid. Reload the editor and try again.');
  }

  const markdown = body.slice(start, end);
  const listPrefix = /^(\s*(?:[-+*]|\d+[.)])[ \t]+)/.exec(markdown);
  if (!listPrefix) {
    if (kind === 'criterion') {
      throw new Error('Acceptance criteria must be Markdown list items before they can be checked.');
    }
    return replaceRange(body, start, end, `- [${checked ? 'x' : ' '}] ${markdown}`);
  }

  const marker = /^(\s*(?:[-+*]|\d+[.)])[ \t]+)\[([ xX])\]([ \t]+)/.exec(markdown);
  const replacement = marker
    ? `${marker[1]}[${checked ? 'x' : ' '}]${marker[3]}${markdown.slice(marker[0].length)}`
    : `${listPrefix[1]}[${checked ? 'x' : ' '}] ${markdown.slice(listPrefix[0].length)}`;
  return replaceRange(body, start, end, replacement);
}

function replaceRange(body: string, start: number, end: number, replacement: string): string {
  return body.slice(0, start) + replacement + body.slice(end);
}
