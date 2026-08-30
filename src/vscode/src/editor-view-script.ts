/**
 * Browser-side behavior for the editor webview.
 */

import { HELP_SCRIPT } from './help';
import type { EditorPayload } from './editor-types';

export function renderEditorBrowserScript(payload: EditorPayload): string {
  const serializedEntity = escapeScriptJson(JSON.stringify(payload.entity));
  const serializedHelpTopics = escapeScriptJson(JSON.stringify(payload.helpTopics));
  const serializedSemantic = escapeScriptJson(JSON.stringify(payload.semantic));
  const serializedTasks = escapeScriptJson(JSON.stringify(payload.options.tasks));
  return `    const vscode = acquireVsCodeApi();
    let initial = ${serializedEntity};
    const state = {
      helpTopics: ${serializedHelpTopics},
      semantic: ${serializedSemantic},
      tasks: ${serializedTasks},
      dependencies: new Set(Array.isArray(initial.dependsOn) ? initial.dependsOn : []),
      checklistPending: false
    };
    const form = document.getElementById('form');
    const errors = document.getElementById('errors');

    document.getElementById('save').addEventListener('click', () => {
      const entity = collectEntity();
      if (entity) {
        vscode.postMessage({ type: 'save', entity });
      }
    });
    document.getElementById('openRaw').addEventListener('click', () => {
      vscode.postMessage({ type: 'openRaw' });
    });
    document.getElementById('archiveEntity')?.addEventListener('click', () => {
      vscode.postMessage({ type: 'archiveEntity' });
    });
    setupTagEditor();
    setupDependencyPicker();
    form.addEventListener('input', event => {
      if (!event.target.matches('[data-checklist]')) vscode.postMessage({ type: 'draftState', dirty: true });
    });
    form.addEventListener('change', event => {
      if (!event.target.matches('[data-checklist]')) vscode.postMessage({ type: 'draftState', dirty: true });
    });
    document.querySelectorAll('[data-open-entity]').forEach(button => {
      button.addEventListener('click', () => {
        vscode.postMessage({ type: 'openEntity', entityId: button.dataset.openEntity });
      });
    });
    document.querySelectorAll('[data-set-milestone-task]').forEach(button => {
      button.addEventListener('click', () => {
        vscode.postMessage({
          type: 'setMilestoneTask',
          taskId: button.dataset.setMilestoneTask,
          assigned: button.dataset.assigned === 'true'
        });
      });
    });
    document.getElementById('addMilestoneTask')?.addEventListener('click', () => {
      const taskId = document.getElementById('milestoneTaskToAdd')?.value;
      if (taskId) vscode.postMessage({ type: 'setMilestoneTask', taskId, assigned: true });
    });
    window.addEventListener('message', event => {
      if (event.data?.type === 'validation') {
        renderErrors(event.data.errors || []);
      }
      if (event.data?.type === 'updateEditor' || event.data?.type === 'saved') {
        applyPayload(event.data.payload);
        if (event.data?.type === 'saved') renderErrors([]);
      }
      if (event.data?.type === 'updateSemantic') {
        state.semantic = event.data.semantic;
        renderSemantic(state.semantic);
      }
      if (event.data?.type === 'checklistDraft') {
        state.checklistPending = false;
        initial = { ...initial, body: event.data.body };
        state.semantic = event.data.semantic;
        renderSemantic(state.semantic);
        renderErrors([]);
        vscode.postMessage({ type: 'draftState', dirty: true });
      }
      if (event.data?.type === 'checklistError') {
        state.checklistPending = false;
        renderSemantic(state.semantic);
        renderErrors([event.data.message || 'Unable to update the checklist item.']);
      }
      if (event.data?.type === 'conflict') {
        renderConflict(event.data);
      }
    });

    function applyPayload(payload) {
      if (!payload?.entity) return;
      initial = payload.entity;
      state.tasks = payload.options?.tasks || state.tasks;
      for (const element of form.elements) {
        if (!element.name || element.type === 'checkbox') continue;
        const value = initial[element.name];
        if (element.name === 'tags') {
          element.value = Array.isArray(value) ? value.join(', ') : '';
        } else if (element.name === 'links') {
          element.value = value ? JSON.stringify(value, null, 2) : '';
        } else if (element.name === 'dueDate' || element.name === 'targetDate') {
          element.value = String(value || '').slice(0, 10);
        } else {
          element.value = value ?? '';
        }
      }
      state.dependencies = new Set(Array.isArray(initial.dependsOn) ? initial.dependsOn : []);
      renderDependencies();
      renderDependencyResults();
      renderTagChips();
      if (payload.semantic) {
        state.semantic = payload.semantic;
        renderSemantic(state.semantic);
      }
      vscode.postMessage({ type: 'draftState', dirty: false });
    }

    function renderConflict(conflict) {
      const description = conflict.reason === 'deleted'
        ? 'This entity was deleted from disk while your editor was open. Your draft is still in this tab.'
        : 'This entity changed on disk while this editor has a draft. Your draft has not been overwritten.';
      errors.style.display = 'block';
      errors.innerHTML = '<strong>Save conflict</strong><p>' + escapeHtml(description) + '</p>'
        + '<div class="actions"><button type="button" id="reloadConflict" class="secondary">Reload from disk</button>'
        + '<button type="button" id="compareConflict" class="secondary">Open Markdown</button>'
        + (conflict.reason === 'changed' ? '<button type="button" id="retryConflict">Retry save</button>' : '')
        + '</div>';
      document.getElementById('reloadConflict')?.addEventListener('click', () => vscode.postMessage({ type: 'reload' }));
      document.getElementById('compareConflict')?.addEventListener('click', () => vscode.postMessage({ type: 'openRaw' }));
      document.getElementById('retryConflict')?.addEventListener('click', () => {
        const entity = collectEntity();
        if (entity) vscode.postMessage({ type: 'retrySave', entity });
      });
    }

    function collectEntity() {
      commitTagInput(false);
      const entity = { ...initial };
      const validationErrors = [];
      for (const element of form.elements) {
        if (!element.name || element.type === 'checkbox') {
          continue;
        }
        entity[element.name] = element.value;
      }

      entity.tags = splitList(entity.tags);
      entity.dependsOn = Array.from(state.dependencies);
      const linksInput = form.querySelector('[name="links"]');
      if (linksInput) {
        const links = parseJson(linksInput.value);
        if (!links.valid) {
          validationErrors.push('Links must be valid JSON.');
        }
        entity.links = links.value;
      }

      if (entity.type !== 'task') {
        delete entity.dependsOn;
      }
      if (entity.type === 'milestone') {
        delete entity.tags;
      }

      if (validationErrors.length > 0) {
        renderErrors(validationErrors);
        return undefined;
      }

      return entity;
    }

    function splitList(value) {
      return String(value || '')
        .split(',')
        .map(item => item.trim())
        .filter(Boolean);
    }

    function parseJson(value) {
      const text = String(value || '').trim();
      if (!text) {
        return { valid: true, value: {} };
      }
      try {
        return { valid: true, value: JSON.parse(text) };
      } catch {
        return { valid: false, value: {} };
      }
    }

    function setupTagEditor() {
      const showButton = document.getElementById('showTagInput');
      const composer = document.getElementById('tagComposer');
      const input = document.getElementById('tagInput');
      if (!showButton || !composer || !input) return;

      showButton.addEventListener('click', () => {
        composer.hidden = false;
        showButton.hidden = true;
        input.focus();
      });
      document.getElementById('commitTag')?.addEventListener('click', () => commitTagInput(true));
      document.getElementById('cancelTag')?.addEventListener('click', closeTagComposer);
      input.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commitTagInput(true);
        }
        if (event.key === 'Escape') closeTagComposer();
      });
      document.getElementById('tagChips')?.addEventListener('click', event => {
        const button = event.target.closest('[data-remove-tag]');
        if (!button) return;
        setTagValues(tagValues().filter(tag => tag !== button.dataset.removeTag));
      });
    }

    function commitTagInput(closeWhenDone) {
      const input = document.getElementById('tagInput');
      if (!input) return;
      const value = input.value.trim();
      if (value) {
        const values = tagValues();
        if (!values.includes(value)) setTagValues([...values, value]);
        input.value = '';
      }
      if (closeWhenDone) closeTagComposer();
    }

    function closeTagComposer() {
      const composer = document.getElementById('tagComposer');
      const showButton = document.getElementById('showTagInput');
      const input = document.getElementById('tagInput');
      if (input) input.value = '';
      if (composer) composer.hidden = true;
      if (showButton) showButton.hidden = false;
    }

    function tagValues() {
      return splitList(document.getElementById('tagValues')?.value);
    }

    function setTagValues(values) {
      const field = document.getElementById('tagValues');
      if (!field) return;
      field.value = values.join(', ');
      renderTagChips();
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }

    function renderTagChips() {
      const container = document.getElementById('tagChips');
      if (!container) return;
      container.innerHTML = tagValues().map(tag =>
        '<span class="tagChip"><span>' + escapeHtml(tag) + '</span>' +
        '<button type="button" data-remove-tag="' + escapeHtml(tag) + '" aria-label="Remove tag ' + escapeHtml(tag) + '">&times;</button></span>'
      ).join('');
    }

    function setupDependencyPicker() {
      const search = document.getElementById('dependencySearch');
      const list = document.getElementById('dependencyList');
      const results = document.getElementById('dependencyResults');
      if (!list) return;

      list.addEventListener('click', event => {
        const removeButton = event.target.closest('[data-remove-dependency]');
        if (removeButton) {
          state.dependencies.delete(removeButton.dataset.removeDependency);
          renderDependencies();
          renderDependencyResults();
          vscode.postMessage({ type: 'draftState', dirty: true });
          return;
        }
        const openButton = event.target.closest('[data-open-dependency]');
        if (openButton) {
          vscode.postMessage({ type: 'openEntity', entityId: openButton.dataset.openDependency });
        }
      });
      results?.addEventListener('click', event => {
        const addButton = event.target.closest('[data-add-dependency]');
        if (!addButton) return;
        state.dependencies.add(addButton.dataset.addDependency);
        if (search) search.value = '';
        renderDependencies();
        renderDependencyResults();
        search?.focus();
        vscode.postMessage({ type: 'draftState', dirty: true });
      });
      search?.addEventListener('input', renderDependencyResults);
      search?.addEventListener('keydown', event => {
        if (event.key !== 'Enter') return;
        const first = results?.querySelector('[data-add-dependency]');
        if (!first) return;
        event.preventDefault();
        first.click();
      });
      renderDependencies();
      renderDependencyResults();
    }

    function renderDependencies() {
      const container = document.getElementById('dependencyList');
      const count = document.getElementById('dependencyCount');
      if (!container) return;
      const dependencies = Array.from(state.dependencies);
      if (count) count.textContent = dependencies.length + (dependencies.length === 1 ? ' task' : ' tasks');
      container.innerHTML = dependencies.length
        ? dependencies.map(id => {
            const task = state.tasks.find(candidate => candidate.id === id);
            return '<div class="dependencyRow"><button type="button" class="dependencyTask" data-open-dependency="' + escapeHtml(id) + '">' +
              '<strong>' + escapeHtml(id) + '</strong><span>' + escapeHtml(task?.title || 'Task not found') + '</span></button>' +
              '<button type="button" class="secondary dependencyRemove" data-remove-dependency="' + escapeHtml(id) + '" aria-label="Remove dependency ' + escapeHtml(id) + '">Remove</button></div>';
          }).join('')
        : '<p class="subtle">No dependencies yet.</p>';
    }

    function renderDependencyResults() {
      const search = document.getElementById('dependencySearch');
      const results = document.getElementById('dependencyResults');
      if (!search || !results) return;
      const query = search.value.trim().toLowerCase();
      if (!query) {
        results.innerHTML = '';
        search.setAttribute('aria-expanded', 'false');
        return;
      }
      const matches = state.tasks.filter(task => (
        task.id !== initial.id &&
        !state.dependencies.has(task.id) &&
        (task.id.toLowerCase().includes(query) || task.title.toLowerCase().includes(query))
      )).slice(0, 20);
      results.innerHTML = matches.length
        ? matches.map(task => '<button type="button" role="option" data-add-dependency="' + escapeHtml(task.id) + '"><strong>' +
          escapeHtml(task.id) + '</strong><span>' + escapeHtml(task.title) + '</span><span aria-hidden="true">+</span></button>').join('')
        : '<p class="subtle">No matching tasks.</p>';
      search.setAttribute('aria-expanded', 'true');
    }

    function renderErrors(messages) {
      if (messages.length === 0) {
        errors.style.display = 'none';
        errors.innerHTML = '';
        return;
      }
      errors.style.display = 'block';
      errors.innerHTML = '<strong>Save blocked</strong><ul>' + messages.map(message => '<li>' + escapeHtml(message) + '</li>').join('') + '</ul>';
    }

    function renderSemantic(semantic) {
      const container = document.getElementById('semanticContent');
      if (!container || !semantic?.inspection) return;
      const inspection = semantic.inspection;
      const documentView = inspection.semantic;
      const criteria = documentView.criteria || [];
      const checked = criteria.filter(item => item.checked === true).length;
      const checkable = criteria.length;
      const relationships = inspection.authoritative.relationships;
      const questions = documentView.questions || [];
      const findings = documentView.findings || [];
      const mentions = inspection.advisory.mentions || [];
      const suggestions = semantic.suggestions || [];
      const progressLabel = checked + ' of ' + checkable + ' checkable acceptance criteria completed';

      container.innerHTML =
        '<div class="semanticHeader"><div><strong>Markdown overview</strong>' +
          '<div class="semanticMeta">A readable view of the ticket file</div></div>' +
          '<div class="semanticActions"><button type="button" id="toggleSemanticAnalysis" class="secondary">' +
            (semantic.analysisEnabled ? 'Hide suggestions' : 'Show suggestions') + '</button>' +
            (semantic.suppressedCount ? '<button type="button" id="restoreSemanticSuggestions" class="secondary">Restore ' + semantic.suppressedCount + ' dismissed</button>' : '') +
          '</div></div>' +
        renderPreamble(documentView.preamble) +
        renderOrderedSections(documentView.sections || []) +
        renderRelationships(inspection.entity.type, relationships) +
        '<div class="semanticGroup"><div class="semanticRow"><h3>Acceptance criteria</h3>' +
          '<div class="semanticProgress"><span class="semanticBadge">' + checked + ' / ' + checkable + ' checked' +
          '</span>' +
          (checkable ? '<progress value="' + checked + '" max="' + checkable + '" aria-label="' + escapeHtml(progressLabel) + '"></progress>' : '') +
          '</div></div>' +
          (criteria.length ? criteria.map(criterion => renderCriterion(criterion, inspection.entity.type === 'task')).join('') : emptySemantic('No acceptance criteria found.')) +
        '</div>' +
        renderEntryGroup('Findings', findings, 'finding') +
        renderEntryGroup('Questions', questions, 'question', inspection.entity.type === 'task') +
        '<div class="semanticGroup"><div class="semanticRow"><h3>Suggestions</h3></div>' +
          (!semantic.analysisEnabled ? emptySemantic('Suggestions are hidden.') :
            suggestions.length ? suggestions.map(renderSuggestion).join('') : emptySemantic('No actionable suggestions.')) +
        '</div>' +
        renderDisclosureGroup('References in text', mentions.map(renderMention).join(''), mentions.length) +
        renderDisclosureGroup(
          'Content notices',
          inspection.diagnostics.map(renderSemanticDiagnostic).join(''),
          inspection.diagnostics.length,
          inspection.diagnostics.some(item => item.severity === 'error')
        );

      container.querySelectorAll('[data-source-start]').forEach(button => {
        button.addEventListener('click', () => vscode.postMessage({
          type: 'openSemanticSource',
          start: Number(button.dataset.sourceStart),
          end: Number(button.dataset.sourceEnd)
        }));
      });
      container.querySelectorAll('[data-checklist]').forEach(input => {
        input.addEventListener('change', () => {
          if (state.checklistPending) {
            renderSemantic(state.semantic);
            return;
          }
          state.checklistPending = true;
          container.querySelectorAll('[data-checklist]').forEach(candidate => { candidate.disabled = true; });
          vscode.postMessage({
            type: 'toggleChecklistItem',
            kind: input.dataset.checklist,
            start: Number(input.dataset.sourceStart),
            end: Number(input.dataset.sourceEnd),
            checked: input.checked
          });
        });
      });
      container.querySelectorAll('[data-dismiss-suggestion]').forEach(button => {
        button.addEventListener('click', () => vscode.postMessage({
          type: 'dismissSemanticSuggestion',
          key: button.dataset.dismissSuggestion
        }));
      });
      container.querySelectorAll('[data-preview-suggestion]').forEach(button => {
        button.addEventListener('click', () => vscode.postMessage({
          type: 'previewSemanticSuggestion',
          key: button.dataset.previewSuggestion
        }));
      });
      container.querySelectorAll('[data-apply-suggestion]').forEach(button => {
        button.addEventListener('click', () => vscode.postMessage({
          type: 'applySemanticSuggestion',
          key: button.dataset.applySuggestion
        }));
      });
      document.getElementById('toggleSemanticAnalysis')?.addEventListener('click', () => {
        vscode.postMessage({ type: 'toggleSemanticAnalysis', enabled: !semantic.analysisEnabled });
      });
      document.getElementById('restoreSemanticSuggestions')?.addEventListener('click', () => {
        vscode.postMessage({ type: 'restoreSemanticSuggestions' });
      });
    }

    function renderCriterion(criterion, editable) {
      const isChecked = criterion.checked === true;
      const stateClass = isChecked ? 'checked' : 'unchecked';
      const stateLabel = isChecked ? 'completed' : 'not completed';
      const mark = editable ? checklistCheckbox('criterion', criterion, isChecked) : '<span class="semanticMark">' + (isChecked ? '[x]' : '[ ]') + '</span>';
      return '<div class="semanticItem ' + stateClass + '">' + mark +
        '<div><div class="semanticText">' + escapeHtml(criterion.text) + '</div><div class="semanticMeta">' + escapeHtml(criterion.provenance) + ' · ' + stateLabel + '</div></div>' +
        sourceButton(criterion.range) + '</div>';
    }

    function renderEntryGroup(title, entries, kind, editable) {
      if (!entries.length) return '';
      return '<div class="semanticGroup"><h3>' + title + '</h3>' +
        entries.map(entry => {
          const isChecked = kind === 'question' && checklistMarkdownChecked(entry.markdown);
          const mark = kind === 'question' && editable
            ? checklistCheckbox('question', entry, isChecked)
            : '<span class="semanticMark">' + (kind === 'question' ? '?' : '•') + '</span>';
          const stateClass = kind === 'question' ? (isChecked ? ' checked' : ' unchecked') : '';
          const stateLabel = kind === 'question' ? ' · ' + (isChecked ? 'completed' : 'not completed') : '';
          return '<div class="semanticItem' + stateClass + '">' + mark +
            '<div><div class="semanticText">' + escapeHtml(entry.text) + '</div><div class="semanticMeta">' + escapeHtml(entry.provenance) + stateLabel + '</div></div>' +
            sourceButton(entry.range) + '</div>';
        }).join('') + '</div>';
    }

    function checklistCheckbox(kind, entry, checked) {
      return '<input type="checkbox" class="semanticChecklist" data-checklist="' + kind + '" data-source-start="' + entry.range.start.offset +
        '" data-source-end="' + entry.range.end.offset + '" aria-label="Mark ' + kind + ' complete"' + (checked ? ' checked' : '') +
        (state.checklistPending ? ' disabled' : '') + '>';
    }

    function checklistMarkdownChecked(markdown) {
      return /^(\\s*(?:[-+*]|\\d+[.)])[ \\t]+)\\[[xX]\\]/.test(markdown || '');
    }

    function renderPreamble(preamble) {
      if (!preamble || preamble.empty || !preamble.text) return '';
      return '<section class="ticketPreamble"><div class="orderedSectionHeader"><h3>Overview</h3>' + sourceButton(preamble.range) + '</div>' +
        '<div class="orderedSectionText">' + escapeHtml(preamble.text) + '</div></section>';
    }

    function renderOrderedSections(sections) {
      if (!sections.length) return '';
      return '<section class="semanticGroup orderedSections"><div class="semanticRow"><h3>Ticket details</h3>' +
        '<span class="semanticBadge">' + sections.length + ' sections</span></div>' +
        '<div class="orderedSectionList">' + sections.map(renderSection).join('') + '</div></section>';
    }

    function renderSection(section) {
      return '<article class="orderedSection"><div class="orderedSectionHeader"><span class="sectionNumber">' + (section.index + 1) + '</span>' +
        '<h4>' + escapeHtml(section.heading) + '</h4>' + sourceButton(section.headingRange) + '</div>' +
        (section.text ? '<div class="orderedSectionText">' + escapeHtml(section.text) + '</div>' : emptySemantic('No content in this section.')) +
        '</article>';
    }

    function renderSuggestion(suggestion) {
      const conclusion = suggestion.conclusion;
      const evidence = suggestion.evidence.length
        ? '<div class="semanticEvidence">Evidence: ' + suggestion.evidence.map(escapeHtml).join(' · ') + '</div>'
        : '';
      const preview = conclusion.repair.previewable
        ? '<button type="button" class="semanticLink" data-preview-suggestion="' + escapeHtml(suggestion.key) + '">Preview change</button>'
        : '';
      const application = suggestion.application;
      const apply = application
        ? '<button type="button" data-apply-suggestion="' + escapeHtml(suggestion.key) + '">Apply…</button>'
        : '';
      const explanation = application
        ? '<details class="semanticExplanation"><summary>Why this suggestion?</summary><p>' +
          escapeHtml(application.explanation) + ' Evidence remains advisory. Exact metadata change: ' +
          escapeHtml(application.exactChange) + '. Only your confirmation authorizes this edit.</p></details>'
        : '<details class="semanticExplanation"><summary>Why no Apply button?</summary><p>This signal is ambiguous, unsupported, already represented, or does not map to an existing compatible PlanFS entity. Review the source manually.</p></details>';
      return '<div class="semanticItem semanticSuggestion"><span class="semanticMark">~</span><div>' +
        '<div class="semanticText">' + escapeHtml(conclusion.message) + '</div>' +
        '<div class="semanticMeta">' + escapeHtml(conclusion.repair.summary) + '</div></div>' +
        '<div class="semanticActions">' + sourceButton(conclusion.range) + preview + apply +
          '<button type="button" class="semanticLink" data-dismiss-suggestion="' + escapeHtml(suggestion.key) + '">Dismiss</button></div>' + evidence + explanation + '</div>';
    }

    function renderMention(mention) {
      return '<div class="semanticItem"><span class="semanticMark">~</span><div><div class="semanticText">' + escapeHtml(mention.id) + '</div>' +
        '<div class="semanticMeta">Mentioned as ' + escapeHtml(mention.form) + '</div></div>' +
        sourceButton(mention.range) + '</div>';
    }

    function renderSemanticDiagnostic(diagnostic) {
      const range = diagnostic.range;
      return '<div class="semanticItem semanticDiagnostic ' + escapeHtml(diagnostic.severity) + '"><span class="semanticMark">!</span><div>' +
        '<div class="semanticText">' + escapeHtml(diagnostic.message) + '</div>' +
        '<div class="semanticMeta">' + escapeHtml(diagnostic.repair.summary) + '</div></div>' +
        (range ? sourceButton(range) : '') + '</div>';
    }

    function renderRelationships(entityType, relationships) {
      const boxes = entityType === 'task'
        ? [
            relationshipBox('Depends on', relationships.dependsOn),
            relationshipBox('Epic', relationships.epic),
            relationshipBox('Milestone', relationships.milestone)
          ]
        : entityType === 'decision'
          ? [
              relationshipBox('Supersedes', relationships.supersedes),
              relationshipBox('Superseded by', relationships.supersededBy)
            ]
          : [];
      if (!boxes.length) return '';
      return '<div class="semanticGroup semanticAuthoritative"><h3>Relationships</h3><div class="relationshipGrid">' + boxes.join('') + '</div></div>';
    }

    function renderDisclosureGroup(title, content, count, open) {
      if (!count) return '';
      return '<details class="semanticGroup semanticDisclosure"' + (open ? ' open' : '') + '><summary><span>' + escapeHtml(title) + '</span>' +
        '<span class="semanticBadge">' + count + '</span></summary><div class="semanticDisclosureBody">' + content + '</div></details>';
    }

    function relationshipBox(label, value) {
      const display = Array.isArray(value) ? (value.join(', ') || 'None') : (value || 'None');
      return '<div class="relationshipBox" aria-label="' + escapeHtml(label) + '"><div class="semanticMeta">' + label + '</div><div class="semanticText">' + escapeHtml(display) + '</div></div>';
    }

    function sourceButton(range) {
      return '<button type="button" class="semanticLink" data-source-start="' + range.start.offset + '" data-source-end="' + range.end.offset + '">Open source</button>';
    }

    function emptySemantic(message) {
      return '<p class="subtle">' + escapeHtml(message) + '</p>';
    }

    function escapeHtml(value) {
      return String(value)
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
    }
    renderSemantic(state.semantic);
    ${HELP_SCRIPT}
`;
}

function escapeScriptJson(json: string): string {
  return json.replace(/</g, '\\u003c');
}
