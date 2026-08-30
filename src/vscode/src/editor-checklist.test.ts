import { updateChecklistItem } from './editor-checklist';

describe('structured editor checklist updates', () => {
  it('toggles an existing task marker without changing surrounding Markdown', () => {
    const body = 'Intro.\n\n## Acceptance Criteria\n\n- [ ] Keep this exact text.\n\n## Notes\n\nUnrelated.';
    const markdown = '- [ ] Keep this exact text.';
    const start = body.indexOf(markdown);

    expect(updateChecklistItem(body, { start, end: start + markdown.length }, true, 'criterion')).toBe(
      body.replace('- [ ] Keep this exact text.', '- [x] Keep this exact text.')
    );
  });

  it('converts an ordinary criterion into a task-list item while preserving its bullet style', () => {
    const body = '## Acceptance Criteria\n\n  * Preserve nesting.';
    const markdown = '  * Preserve nesting.';
    const start = body.indexOf(markdown);

    expect(updateChecklistItem(body, { start, end: body.length }, true, 'criterion')).toBe(
      '## Acceptance Criteria\n\n  * [x] Preserve nesting.'
    );
  });

  it('converts an ordinary question paragraph and can later uncheck it', () => {
    const body = 'Intro.\n\n## Questions\n\nShould this ship?\n\n## Notes\n\nKeep me.';
    const markdown = 'Should this ship?';
    const start = body.indexOf(markdown);
    const checked = updateChecklistItem(body, { start, end: start + markdown.length }, true, 'question');
    const converted = '- [x] Should this ship?';
    const convertedStart = checked.indexOf(converted);

    expect(checked).toContain(converted);
    expect(updateChecklistItem(
      checked,
      { start: convertedStart, end: convertedStart + converted.length },
      false,
      'question'
    )).toBe(checked.replace('[x]', '[ ]'));
    expect(checked).toContain('## Notes\n\nKeep me.');
  });

  it('rejects stale ranges instead of modifying arbitrary Markdown', () => {
    expect(() => updateChecklistItem('Short body', { start: 6, end: 99 }, true, 'question'))
      .toThrow('source range is no longer valid');
  });
});
