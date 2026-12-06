import { recordTypes } from './record-fields.mjs';
import { researchTypes, researchFields, modes, outcomes, createAssignment, parseResults,
  reviewFinding, approvedResearch, approvedPublicSources, cleanResearchUrl } from './research.mjs';
import { loadResearchRecords, listSharedResearch, openSharedResearch, saveSharedResearch } from './research-data.mjs';

const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const options = (items, current) => items.map(([key, label]) =>
  `<option value="${escape(key)}"${key === current ? ' selected' : ''}>${escape(label)}</option>`).join('');
const format = value => value == null ? '—' : typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value);
const json = data => JSON.stringify(data, null, 2);
const privateFormat = 'tvtt-private-research-workspace';
const maxFileSize = 8 * 1024 * 1024;

function download(name, data) {
  const url = URL.createObjectURL(new Blob([json(data)], { type: 'application/json' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function readFile(file) {
  if (!file || file.size > maxFileSize) throw new Error('Choose a JSON file smaller than 8 MiB.');
  try {
    return JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('The file does not contain valid JSON.');
  }
}

function restore(snapshot, project) {
  const { packet, targets, matches, results, reviews } = snapshot || {};
  if (snapshot?.project !== project || packet?.format !== 'tvtt-research-packet' || packet.version !== 1
    || !researchTypes.includes(packet.record_type) || !/^[\da-f-]{36}$/i.test(packet.assignment_id)
    || !Array.isArray(packet.records) || !packet.records.length || packet.records.length > 50 || !Array.isArray(targets)
    || targets.length !== packet.records.length || !matches || !packet.candidates || !reviews) {
    throw new Error('Choose a private workbench file created for this TVTT Core project.');
  }
  const fields = new Set(researchFields(packet.record_type).map(field => field.key));
  if (packet.records.some((row, index) => row?.key !== targets[index]?.key || !targets[index]?.baseline
    || !Array.isArray(row.requested_fields) || row.requested_fields.some(key => !fields.has(key)))) {
    throw new Error('The private workbench file has invalid targets or fields.');
  }
  if (results) parseResults(snapshot, { ...results, format: 'tvtt-research-results', version: 1, assignment_id: packet.assignment_id });
  return snapshot;
}

export function createResearchWorkbench(root, { getContext, onHandoff, onInspect }) {
  root.innerHTML = `
    <p data-research-status class="save-status" role="status"></p>
    <section class="research-panel">
      <h2>Configure assignment</h2>
      <form data-research-config>
        <div class="event-fields">
          <label>Record type <select name="type">${options(researchTypes.map(key => [key, recordTypes[key].label]))}</select></label>
          <label>Research mode <select name="mode">${options(Object.entries(modes))}</select></label>
          <label>Records per batch <select name="limit">${options([[5, 5], [10, 10], [20, 20], [50, 50]], 10)}</select></label>
        </div>
        <div data-research-fields></div>
        <label class="research-label">Record list <span class="count" data-list-hint></span>
          <textarea name="lines" rows="4" maxlength="14000" placeholder="Public name, or Core ID | public search name"></textarea>
        </label>
        <label class="checkbox research-consent"><input type="checkbox" name="publicOnly"> Any names and clues I enter are public and can be shared externally.</label>
        <div class="actions"><button type="submit" class="primary">Prepare packet</button></div>
      </form>
    </section>
    <details class="draft-section research-panel" open>
      <summary><strong>Shared assignments</strong></summary>
      <div><p data-shared-status class="count"></p><div class="actions">
        <button type="button" data-action="refresh-shared">Refresh queue</button>
        <select data-shared aria-label="Shared assignments" hidden></select>
        <button type="button" data-action="open-shared" hidden>Open shared assignment</button>
      </div></div>
    </details>
    <section class="research-panel" aria-label="Assignment files">
      <h2>Assignment files</h2>
      <div class="event-fields">
        <label>Open a private workbench file <input type="file" data-file="workspace" accept=".json,application/json"></label>
        <label>Import research results <input type="file" data-file="results" accept=".json,application/json" disabled></label>
      </div>
      <div data-packet></div>
    </section>
    <section class="research-panel" data-review aria-label="Private review" hidden></section>`;
  const part = selector => root.querySelector(selector);
  const config = part('[data-research-config]');
  let assignment;
  let revision = 0;
  let sharedAvailable = false;
  let dirty = false;
  const editing = new Set();
  let busy = false;
  let selected = 0;
  let controller = new AbortController();
  let queueRequest;

  function say(message, error = false) {
    const status = part('[data-research-status]');
    status.textContent = message;
    status.classList.toggle('error', error);
  }

  function fieldPicker() {
    const groups = new Map();
    for (const field of researchFields(config.elements.type.value)) {
      if (!groups.has(field.group)) groups.set(field.group, []);
      groups.get(field.group).push(field);
    }
    part('[data-research-fields]').innerHTML = `<fieldset class="record-fieldset"><legend>Fields to research</legend>
      ${[...groups].map(([group, fields], index) => `<details class="draft-section" ${index ? '' : 'open'}>
        <summary>${escape(group)}</summary><div class="research-options">
        <label class="checkbox"><input type="checkbox" data-field-group> Select this group</label>
        ${fields.map(field => `<label class="checkbox"><input type="checkbox" name="field" value="${field.key}"> ${escape(field.label)}</label>`).join('')}
        </div></details>`).join('')}</fieldset>`;
  }

  function listHint() {
    part('[data-list-hint]').textContent = config.elements.mode.value === 'identify'
      ? 'One per line. Use | for an optional public clue.'
      : 'Optional. Leave blank to select existing public records automatically.';
  }

  function activeView() {
    part('[data-file="results"]').disabled = !assignment || Boolean(assignment.results);
    const packet = part('[data-packet]');
    packet.innerHTML = assignment ? `
      <p><strong>${escape(recordTypes[assignment.packet.record_type].label)}</strong> · ${assignment.targets.length} records
        · ${assignment.results ? 'Private review' : 'Awaiting results'}</p>
      <details class="draft-section"><summary>Preview outbound JSON</summary><div><pre>${escape(json(assignment.packet))}</pre></div></details>
      <div class="actions">
        <button type="button" class="primary" data-action="packet">Download research packet</button>
        <button type="button" data-action="backup">Download private workbench file</button>
        ${sharedAvailable ? '<button type="button" data-action="save-shared">Save to shared queue</button>' : ''}
      </div>
      <p class="count">Send ChatGPT the research packet. Keep the private workbench file for reopening this assignment in Control Room.</p>` : '';
    renderReview();
  }

  function renderReview() {
    const panel = part('[data-review]');
    panel.hidden = !assignment?.results;
    panel.replaceChildren();
    if (panel.hidden) return;
    const target = assignment.targets[selected];
    const record = assignment.results.records[selected];
    const reviews = assignment.reviews[target.key] || {};
    const type = assignment.packet.record_type;
    const { values, relationships } = approvedResearch(assignment, target.key);
    const canOpen = Object.keys(values).length || (type === 'events' && Object.keys(relationships).length);
    const counts = assignment.results.records.flatMap(row => Object.keys(row.fields)
      .map(field => assignment.reviews[row.key]?.[field]?.decision || 'pending'));
    panel.innerHTML = `<h2>Private review</h2>
      <p class="count">${escape(assignment.results.provider)} · ${counts.filter(value => value === 'pending').length} pending ·
      ${counts.filter(value => value === 'approved').length} approved · ${counts.filter(value => value === 'rejected').length} rejected</p>
      <div class="event-fields"><label>Review record <select data-review-record>${options(assignment.targets.map((row, index) =>
        [index, `${row.name} ${row.id ? '(existing)' : '(new candidate)'}`]), selected)}</select></label></div>
      <div class="actions">
        ${canOpen ? '<button type="button" class="primary" data-action="handoff">Open approved values in editor</button>' : ''}
        ${target.id ? '<button type="button" data-action="inspect">Open current Core record</button>' : ''}
        ${approvedPublicSources(assignment).length ? '<button type="button" data-action="references">Download approved references</button>' : ''}
      </div>
      <p class="count">Review decisions are private. Saving in the existing editor may update a live record.</p>
      ${researchFields(type).filter(field => Object.hasOwn(record.fields, field.key))
        .map(field => findingForm(field, record.fields[field.key], reviews[field.key], target)).join('')}`;
  }

  function findingForm(field, finding, review, target) {
    const previous = target.baseline[field.key];
    const value = review ? review.value : finding.value;
    const typedJson = !['url', 'text', 'textarea', 'date', 'time', 'email', 'enum'].includes(field.kind);
    const directory = getContext()?.directory?.[field.ref] || [];
    const matchInputs = field.kind === 'matches' && Array.isArray(value) ? value.map((match, index) => {
      const proposed = assignment.matches[match.candidate_key];
      const suggestedId = review?.resolvedMatches?.[index] || (match.status === 'matched' ? proposed?.id : '');
      const choices = directory.filter(row => row.id === suggestedId || row.name.toLowerCase() === match.name.toLowerCase());
      if (proposed && !choices.some(row => row.id === proposed.id)) choices.push(proposed);
      return `<label>${escape(match.name)} <select name="match-${index}">
        ${options([['', 'Leave for manual resolution'], ...choices.map(row =>
          [row.id, [row.name, row.city, row.region].filter(Boolean).join(' · ')])], suggestedId)}</select></label>`;
    }).join('') : '';
    const sources = finding.sources.map((source, index) => `
      <li><a href="${escape(cleanResearchUrl(source.url))}" target="_blank" rel="noopener noreferrer">${escape(source.title)}</a>
        <span class="count"> · ${escape(source.accessed_on)}</span><p>${escape(source.evidence)}</p>
        ${target.wasPublic ? `<label class="checkbox"><input type="checkbox" name="public-source" value="${index}" ${review?.publicSources.includes(index) ? 'checked' : ''}>
          Approve for public references</label>` : ''}</li>`).join('');
    return `<details class="draft-section" data-finding="${field.key}">
      <summary><strong>${escape(field.label)}</strong><span>${escape(outcomes[finding.status])} · ${escape(review?.decision || 'pending')}</span></summary>
      <div><p>At assignment time</p><pre>${escape(format(previous))}</pre>
        ${finding.notes ? `<p>${escape(finding.notes)}</p>` : ''}
        ${review && format(review.value) !== format(finding.value) ? `<details><summary>Original research value</summary><pre>${escape(format(finding.value))}</pre></details>` : ''}
        ${sources ? `<ul class="research-sources">${sources}</ul>` : ''}
        <form data-finding-form="${field.key}" data-json="${typedJson}">
          <div class="event-fields">
            <label class="full-field">Proposed value${typedJson ? ' (JSON)' : ''}<textarea rows="3" name="value">${escape(value == null ? '' : format(value))}</textarea></label>
            ${matchInputs}
            <label>Decision <select name="decision">${options([['pending', 'Pending'], ['approved', 'Approve'], ['rejected', 'Reject']], review?.decision || 'pending')}</select></label>
            <label>Review note <textarea rows="2" maxlength="8000" name="note">${escape(review?.note)}</textarea></label>
          </div>
          ${field.kind === 'matches' ? '<p class="count">Check the Core match for each proposed relationship. Save any edits to the proposed JSON before selecting a match.</p>' : ''}
          ${field.kind === 'media' ? '<p class="count">Media stays in evidence review. Use the existing media workflow to release files with documented permission.</p>' : ''}
          <button type="submit">Save field review</button><p class="save-status" role="status"></p>
        </form></div></details>`;
  }

  function canReplace() {
    if (busy) return false;
    return !(dirty || editing.size) || confirm('Replace the current assignment and discard unsaved workbench changes?');
  }

  function setAssignment(next, nextRevision = 0, unsaved = false) {
    assignment = next;
    revision = nextRevision;
    dirty = unsaved;
    editing.clear();
    selected = 0;
    activeView();
  }

  async function run(operation) {
    if (busy || !getContext()?.client) return;
    busy = true;
    const current = controller;
    try {
      await operation(current.signal, getContext());
    } catch (error) {
      if (!current.signal.aborted) say(error.message, true);
    } finally {
      if (current === controller) busy = false;
    }
  }

  async function refreshShared() {
    const context = getContext();
    if (!context?.client) return;
    queueRequest?.abort();
    const request = new AbortController();
    queueRequest = request;
    try {
      const rows = await listSharedResearch(context.client, request.signal);
      if (request.signal.aborted) return;
      const picker = part('[data-shared]');
      picker.innerHTML = options((rows || []).map(row => [row.assignment_id,
        `${recordTypes[row.record_type].label} · ${row.stage} · ${row.saved_at.slice(0, 10)} · ${row.assignment_id.slice(0, 8)}`]), picker.value);
      picker.hidden = part('[data-action="open-shared"]').hidden = !rows?.length;
      part('[data-shared-status]').textContent = rows
        ? rows.length ? 'Showing up to 50 recently saved assignments.' : 'No shared assignments yet.'
        : 'Shared storage is awaiting database setup. Use private workbench files to resume or hand off work.';
      if (sharedAvailable !== Boolean(rows)) {
        sharedAvailable = Boolean(rows);
        if (!editing.size) activeView();
      }
    } catch (error) {
      if (!request.signal.aborted) part('[data-shared-status]').textContent = error.message;
    }
  }

  config.addEventListener('submit', event => {
    event.preventDefault();
    if (!canReplace()) return;
    const form = new FormData(config);
    const lines = form.get('lines').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    if (lines.length && !form.has('publicOnly')) return say('Confirm the list contains public names and clues before preparing the packet.', true);
    const keys = form.getAll('field');
    if (!keys.length) return say('Select at least one research field.', true);
    void run(async (signal, context) => {
      say('Loading Core records and published context…');
      const type = form.get('type');
      const data = await loadResearchRecords(context.client, type, context.scope, signal);
      if (signal.aborted) return;
      const next = createAssignment({ type, keys, mode: form.get('mode'), limit: Number(form.get('limit')), lines, ...data });
      setAssignment({ ...next, project: context.project, scope: context.scope }, 0, true);
      say('Packet ready. Download it for ChatGPT and save a private copy for importing the results later.');
    });
  });

  root.addEventListener('input', event => {
    const finding = event.target.closest('[data-finding]');
    if (finding) editing.add(finding.dataset.finding);
  });
  root.addEventListener('change', event => {
    const control = event.target;
    if (control === config.elements.type) fieldPicker();
    if (control === config.elements.mode) listHint();
    if (control.matches('[data-field-group]')) {
      for (const input of control.closest('details').querySelectorAll('[name=field]')) input.checked = control.checked;
    }
    if (control.name === 'field') {
      const group = control.closest('details');
      const all = [...group.querySelectorAll('[name=field]')];
      const toggle = group.querySelector('[data-field-group]');
      toggle.checked = all.every(input => input.checked);
      toggle.indeterminate = !toggle.checked && all.some(input => input.checked);
    }
    if (control.matches('[data-review-record]')) {
      if (editing.size && !confirm('Discard unsaved field edits?')) {
        control.value = String(selected);
        return;
      }
      selected = Number(control.value);
      editing.clear();
      renderReview();
      part('[data-review-record]').focus();
    }
    if (!control.dataset.file) return;
    const file = control.files[0];
    control.value = '';
    if (!file || (control.dataset.file === 'workspace' && !canReplace())) return;
    void run(async (signal, context) => {
      const data = await readFile(file);
      if (signal.aborted) return;
      if (control.dataset.file === 'workspace') {
        if (data.format !== privateFormat || data.version !== 1) throw new Error('Choose a private workbench file.');
        setAssignment(restore(data.snapshot, context.project), data.revision || 0);
        say('Private assignment opened.');
      } else {
        if (!assignment || assignment.results) throw new Error('Open an assignment that is awaiting results.');
        assignment.results = parseResults(assignment, data);
        dirty = true;
        activeView();
        say('Results imported for private review.');
      }
    });
  });

  root.addEventListener('submit', event => {
    const form = event.target;
    if (!form.dataset.findingForm) return;
    event.preventDefault();
    if (busy) return;
    const field = researchFields(assignment.packet.record_type).find(item => item.key === form.dataset.findingForm);
    const target = assignment.targets[selected];
    const feedback = form.querySelector('[role=status]');
    try {
      const details = form.closest('[data-finding]');
      const publicSources = [...details.querySelectorAll('[name=public-source]:checked')].map(input => Number(input.value));
      const previous = assignment.reviews[target.key]?.[field.key];
      const original = assignment.results.records[selected].fields[field.key];
      const raw = form.elements.value.value.trim();
      if (!raw && (previous?.value ?? original.value) != null) throw new Error('Enter a corrected value or reject the finding.');
      const parsed = raw ? form.dataset.json === 'true' ? JSON.parse(raw) : raw : undefined;
      const sameMatches = field.kind === 'matches' && json(parsed) === json(previous?.value ?? original.value);
      const resolvedMatches = sameMatches ? parsed.map((_, index) =>
        form.elements.namedItem(`match-${index}`)?.value || null) : undefined;
      const review = reviewFinding(assignment, target.key, field, { decision: form.elements.decision.value,
        raw: parsed, note: form.elements.note.value, publicSources, resolvedMatches });
      (assignment.reviews[target.key] ||= {})[field.key] = review;
      dirty = true;
      editing.delete(field.key);
      if (editing.size) {
        const wrapper = document.createElement('template');
        wrapper.innerHTML = findingForm(field, original, review, target);
        details.replaceWith(wrapper.content);
      } else activeView();
      const saved = part(`[data-finding="${field.key}"]`);
      saved.open = true;
      saved.querySelector('[role=status]').textContent = 'Field review saved to this workbench.';
      saved.querySelector('summary').focus();
    } catch (error) {
      feedback.textContent = error.message;
      feedback.classList.add('error');
    }
  });

  root.addEventListener('click', event => {
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (!action || busy) return;
    if (action === 'refresh-shared') return void refreshShared();
    if (action === 'open-shared' && canReplace()) {
      const id = part('[data-shared]').value;
      return void run(async (signal, context) => {
        const row = await openSharedResearch(context.client, id, signal);
        if (signal.aborted) return;
        setAssignment(restore(row.snapshot, context.project), row.revision);
        say('Shared assignment opened.');
      });
    }
    if (!assignment) return;
    const prefix = `tvtt-${assignment.packet.record_type}-${assignment.packet.assignment_id.slice(0, 8)}`;
    if (action === 'packet') return download(`${prefix}-packet.json`, assignment.packet);
    if (editing.size) return say('Save each edited field review before continuing.', true);
    if (action === 'backup') {
      download(`${prefix}-PRIVATE.json`, { format: privateFormat, version: 1, revision, snapshot: assignment });
      dirty = false;
      return say('Private workbench file downloaded.');
    }
    if (action === 'references') return download(`${prefix}-approved-references.json`, approvedPublicSources(assignment));
    if (action === 'inspect') return onInspect(assignment.packet.record_type, assignment.targets[selected].id);
    if (action === 'save-shared') return void run(async (signal, context) => {
      await saveSharedResearch(context.client, assignment, revision, signal);
      if (signal.aborted) return;
      revision++;
      dirty = false;
      say('Private assignment saved to the shared queue.');
      void refreshShared();
    });
    if (action === 'handoff') return onHandoff(assignment.packet.record_type, {
      ...approvedResearch(assignment, assignment.targets[selected].key), scope: assignment.scope || '',
    });
  });

  fieldPicker();
  listHint();
  return { refreshShared, hasDraft: () => dirty || Boolean(editing.size), reset() {
    controller.abort();
    queueRequest?.abort();
    controller = new AbortController();
    busy = sharedAvailable = false;
    config.reset();
    fieldPicker();
    listHint();
    part('[data-shared]').replaceChildren();
    part('[data-shared]').hidden = part('[data-action="open-shared"]').hidden = true;
    part('[data-shared-status]').textContent = '';
    setAssignment(undefined);
    say('');
  } };
}
