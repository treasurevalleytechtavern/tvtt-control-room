import { recordTypes } from './record-fields.mjs';
import { researchTypes, researchFields, modes, outcomes, createAssignment, importResearchResults, isMissing,
  reviewFinding, approvedResearch, approvedPublicSources, cleanResearchUrl, activeResearch, researchHistory,
  researchArchivedAt, setResearchArchived, validateResearchHistory, researchApplications,
  saveResearchApplications, lastResearchApplication, saveGenreReview, currentGenreReviews, recordParentGenreApproval,
  skipLineupPerformer, approvedEventRelationshipIssue } from './research.mjs';
import { loadResearchRecords, listSharedResearch, openSharedResearch, saveSharedResearch,
  loadGenreAssignment, saveGenreResearch, saveParentGenre, createResearchEventRecord } from './research-data.mjs';
import { applyApprovedResearch, researchApplyPlan } from './research-apply.mjs';
import { genreWorkflows, genreField, genreGapLabel, isGenreWorkflow, mountGenreReview } from './genre-review.mjs';

const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const options = (items, current) => items.map(([key, label]) =>
  `<option value="${escape(key)}"${key === current ? ' selected' : ''}>${escape(label)}</option>`).join('');
const format = value => value == null ? '—' : typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value);
const json = data => JSON.stringify(data, null, 2);
const sentenceCase = value => value.charAt(0).toUpperCase() + value.slice(1);
const decisionFor = review => review?.decision || 'pending';
const artistKinds = recordTypes.artists.fields.find(field => field.key === 'artist_type').choices;
const relatedOption = row => [row.id, [row.name, row.city, row.region, row.address_line_1].filter(Boolean).join(' · ')];
const displayedValue = (finding, review) => review ? review.value : finding.value;
const batchKinds = new Set(['text', 'textarea', 'url', 'email', 'enum', 'number', 'boolean', 'date', 'time']);
const privateFormat = 'tvtt-private-research-workspace';

function valueSummary(field, value, finding) {
  if (value == null) return finding ? outcomes[finding.status] : '—';
  if (field.kind === 'boolean') return value ? 'Yes' : 'No';
  if (field.kind === 'enum') return sentenceCase(String(value).replaceAll('_', ' '));
  if (field.kind === 'matches' && Array.isArray(value)) return value.map(match =>
    match.name + (match.status !== 'matched' ? ` (${match.status === 'uncertain' ? 'uncertain' : 'new candidate'})` : '')).join(' · ');
  if (field.kind === 'media' && value.url) return [value.url, value.credit, `Permission ${value.permission?.status || 'unknown'}`].filter(Boolean).join(' · ');
  if (Array.isArray(value)) return value.join(' · ');
  return format(value);
}

function matchId(match, review, index, candidates) {
  if (Array.isArray(review?.resolvedMatches)) return review.resolvedMatches[index] || '';
  return match.status === 'matched' ? candidates[match.candidate_key]?.id || '' : '';
}

function valueEditor(field, value) {
  const { kind } = field;
  if (kind === 'boolean' || kind === 'enum') {
    const choices = kind === 'boolean' ? [['true', 'Yes'], ['false', 'No']]
      : field.choices.map(choice => [choice, sentenceCase(choice.replaceAll('_', ' '))]);
    return `<select name="value">${options([['', 'No proposed value'], ...choices], String(value ?? ''))}</select>`;
  }
  if (['url', 'email', 'number', 'date', 'time', 'text'].includes(kind)) {
    return `<input name="value" type="${kind}" value="${escape(value)}"${kind === 'number' ? ` step="${field.step || 'any'}"` : ''}>`;
  }
  return `<textarea rows="4" name="value">${escape(value == null ? '' : format(value))}</textarea>`;
}

function download(name, data) {
  const url = URL.createObjectURL(new Blob([json(data)], { type: 'application/json' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function readFile(file, privateFile) {
  const limit = privateFile ? 32 : 8;
  if (!file || file.size > limit * 1024 * 1024) throw new Error(`Choose a JSON file smaller than ${limit} MiB.`);
  try {
    return JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('The file does not contain valid JSON.');
  }
}

function restore(snapshot, project) {
  const { packet, targets, matches, reviews } = snapshot || {};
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
  validateResearchHistory(snapshot);
  return snapshot;
}

export function createResearchWorkbench(root, { getContext, onHandoff, onInspect, onApplied }) {
  root.innerHTML = `
    <p data-research-status class="save-status" role="status"></p>
    <section class="research-panel" data-review aria-label="Private review" hidden></section>
    <details class="draft-section research-panel" data-setup open>
    <summary><strong>Assignment setup and files</strong></summary>
    <div>
    <section class="research-panel">
      <h2>Configure assignment</h2>
      <form data-research-config>
        <div class="event-fields">
          <label>Research workflow <select name="workflow">${options([['', 'General research'], ...Object.entries(genreWorkflows)])}</select></label>
          <label data-record-type>Record type <select name="type">${options(researchTypes.filter(key => key !== 'genres').map(key => [key, recordTypes[key].label]))}</select></label>
          <label>Research mode <select name="mode">${options(Object.entries(modes))}</select></label>
          <label>Records per batch <select name="limit">${options([[5, 5], [10, 10], [20, 20], [50, 50]], 10)}</select></label>
        </div>
        <div data-research-fields></div>
        <label class="research-label">Record list <span class="count" data-list-hint></span>
          <textarea name="lines" rows="4" maxlength="14000" placeholder="Public name, or Core ID | public search name"></textarea>
        </label>
        <label class="checkbox research-consent"><input type="checkbox" name="publicOnly"> Any names and clues I enter are public and can be shared externally.</label>
        <label class="checkbox research-consent" data-unpublished-artists hidden>
          <input type="checkbox" name="includeUnpublished"> Include unpublished Core artists whose names can be shared.</label>
        <div class="actions"><button type="submit" class="primary">Prepare packet</button></div>
      </form>
    </section>
    <details class="draft-section research-panel" open>
      <summary><strong>Shared assignments</strong></summary>
      <div><p data-shared-status class="count"></p><div class="actions">
        <button type="button" data-action="refresh-shared">Refresh queue</button>
        <label class="checkbox"><input type="checkbox" data-show-archived> Archived only</label>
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
    </div>
    </details>
    <dialog data-apply-confirm aria-labelledby="research-apply-title">
      <header><h2 id="research-apply-title">Apply approved changes</h2></header>
      <form method="dialog" class="research-apply-confirm">
        <p data-apply-description></p>
        <p>Approved changes to existing public records can appear on connected sites after this save.</p>
        <div class="actions">
          <button type="submit" value="cancel" autofocus>Cancel</button>
          <button type="submit" class="primary" value="apply">Apply to TVTT Core</button>
        </div>
      </form>
    </dialog>`;
  const part = selector => root.querySelector(selector);
  const config = part('[data-research-config]');
  const applyDialog = part('[data-apply-confirm]');
  let assignment;
  const eventRelated = { event_artists: new Map(), venue_id: new Map() };
  let batchReport = [];
  let revision = 0;
  let sharedAvailable = false;
  let dirty = false;
  const editing = new Set();
  let busy = false;
  let selected = 0;
  let pendingOnly = false;
  let controller = new AbortController();
  let queueRequest;

  function say(message, error = false) {
    const status = part('[data-research-status]');
    status.textContent = message;
    status.classList.toggle('error', error);
  }

  function fieldPicker() {
    const workflow = config.elements.workflow.value;
    const container = part('[data-research-fields]');
    part('[data-record-type]').hidden = container.hidden = Boolean(workflow);
    part('[data-unpublished-artists]').hidden = workflow !== 'artist_genres';
    const mode = config.elements.mode;
    const modeChoices = workflow === 'artist_genres'
      ? [['missing', 'Find artists missing a primary or secondary genre'], ['verify', 'Review existing artist genres']]
      : workflow === 'genre_catalog'
        ? [['missing', 'Find genres missing a description or parent'], ['verify', 'Review existing genre entries']]
        : Object.entries(modes);
    mode.innerHTML = options(modeChoices, mode.value);
    if (workflow) { container.replaceChildren(); return; }
    const groups = new Map();
    for (const field of researchFields(config.elements.type.value)) {
      if (['artist_genres', 'event_genres', 'genre_classification'].includes(field.key)) continue;
      if (!groups.has(field.group)) groups.set(field.group, []);
      groups.get(field.group).push(field);
    }
    container.innerHTML = `<fieldset class="record-fieldset"><legend>Fields to research</legend>
      ${[...groups].map(([group, fields], index) => `<details class="draft-section" ${index ? '' : 'open'}>
        <summary>${escape(group)}</summary><div class="research-options">
        <label class="checkbox"><input type="checkbox" data-field-group> Select this group</label>
        ${fields.map(field => `<label class="checkbox"><input type="checkbox" name="field" value="${field.key}"> ${escape(field.label)}</label>`).join('')}
        </div></details>`).join('')}</fieldset>`;
  }

  function listHint() {
    part('[data-list-hint]').textContent = config.elements.workflow.value
      ? 'Optional. Enter existing records to review, or leave blank for a batch from Core.'
      : config.elements.mode.value === 'identify'
      ? 'One per line. Use | for an optional public clue.'
      : 'Optional. Leave blank to select existing public records automatically.';
  }

  function activeView() {
    const archived = Boolean(researchArchivedAt(assignment));
    const hasResults = Boolean(activeResearch(assignment).results);
    const artistGenreBatch = assignment?.packet.workflow === 'artist_genres';
    part('[data-setup]').open = !hasResults && !archived;
    part('[data-file="results"]').disabled = !assignment || archived;
    const packet = part('[data-packet]');
    packet.innerHTML = assignment ? `
      <p><strong>${escape(recordTypes[assignment.packet.record_type].label)}</strong> · ${assignment.targets.length} records
        · ${archived ? 'Archived' : hasResults ? 'Private review' : 'Awaiting results'}</p>
      <details class="draft-section"><summary>Preview outbound JSON</summary><div><pre>${escape(json(assignment.packet))}</pre></div></details>
      <div class="actions">
        <button type="button" class="primary" data-action="packet">Download research packet</button>
        ${hasResults || archived ? '' : `${saveButtons()}<button type="button" data-action="archive">Archive assignment</button>`}
      </div>
      <p class="count">Send ChatGPT the research packet. Keep the private workbench file for reopening this assignment in Control Room.</p>
      ${artistGenreBatch ? `<details class="draft-section"><summary>Artist genre gaps in this packet</summary>
        <div><ul class="research-sources">${assignment.targets.map(target => `<li><strong>${escape(target.name)}</strong>
          · ${escape(genreGapLabel(target.baseline.genre_classification || []))}</li>`).join('')}</ul></div></details>` : ''}` : '';
    renderReview();
  }

  function saveButtons() {
    return `${sharedAvailable ? '<button type="button" data-action="save-shared">Save to shared queue</button>' : ''}
      <button type="button" data-action="backup">Download private workbench file</button>`;
  }

  function currentReview() {
    const target = assignment.targets[selected];
    const active = activeResearch(assignment);
    const { fields } = active.results.records[selected];
    const reviews = active.reviews[target.key] || {};
    const rows = researchFields(assignment.packet.record_type).filter(field => Object.hasOwn(fields, field.key))
      .map(field => ({ field, finding: fields[field.key], review: reviews[field.key], target }));
    return { target, rows };
  }

  const eligibleForBatch = ({ field, finding, review, target }) => decisionFor(review) === 'pending'
    && finding.status === 'found' && batchKinds.has(field.kind) && isMissing(target.baseline[field.key])
    && !isMissing(displayedValue(finding, review)) && !editing.has(field.key);

  function renderReview() {
    const panel = part('[data-review]');
    const archived = Boolean(researchArchivedAt(assignment));
    panel.hidden = !activeResearch(assignment).results && !archived;
    panel.replaceChildren();
    if (panel.hidden) return;
    const historySize = researchHistory(assignment).length;
    const history = historySize ? `<button type="button" data-action="history">Download private review history</button>` : '';
    if (archived) {
      panel.innerHTML = `<h2 tabindex="-1" data-review-heading>Archived research</h2>
        <p>Reopen this assignment to review its findings or upload an update.</p>
        <div class="actions">
          <button type="button" class="primary" data-action="reopen">Reopen assignment</button>
          <button type="button" data-action="new-assignment">Start another assignment</button>
          ${history}
          ${saveButtons()}
        </div>`;
      return;
    }
    if (isGenreWorkflow(assignment)) {
      renderGenreWorkflow(panel);
      return;
    }
    const { target, rows } = currentReview();
    const coreId = target.id || researchApplications(assignment)[target.key]?.id;
    panel.innerHTML = `<h2 tabindex="-1" data-review-heading>Review findings</h2>
      <div class="actions research-review-intake">
        <button type="button" data-action="upload-update">Upload updated JSON</button>
        <button type="button" data-action="new-assignment">Start another assignment</button>
        <button type="button" data-action="archive">Archive review</button>
      </div>
      <p class="count">Use an updated file for this packet, or start another assignment for different records or fields.</p>
      <div class="actions research-apply-bar">
        <button type="button" class="primary" data-action="apply" hidden></button>
        <span class="count" data-apply-summary></span>
      </div>
      ${renderBatchReport()}
      <div class="research-review-toolbar">
        <label>Record ${selected + 1} of ${assignment.targets.length} <select data-review-record>${options(assignment.targets.map((row, index) =>
          [index, `${row.name} ${row.id ? '' : '(new candidate)'}`.trim()]), selected)}</select></label>
        <div class="actions">
          <button type="button" data-review-step="-1" ${selected === 0 ? 'disabled' : ''}>Previous record</button>
          <button type="button" data-review-step="1" ${selected + 1 === assignment.targets.length ? 'disabled' : ''}>Next record</button>
        </div>
      </div>
      <div class="research-review-toolbar research-review-filters">
        <label class="checkbox"><input type="checkbox" data-pending-only ${pendingOnly ? 'checked' : ''}> Pending only</label>
        <div class="actions">
          <button type="button" data-action="approve-new" title="Approve found values for empty fields on this record"></button>
          <span class="count" data-review-count role="status"></span>
        </div>
      </div>
      <div class="research-review-labels" aria-hidden="true"><span>Field</span><span>Proposed value</span><span>Decision</span></div>
      <div data-review-rows>${rows.map(findingRow).join('')}</div>
      <p class="count" data-review-empty hidden>No pending fields for this record.</p>
      <div class="actions research-review-actions">
        <button type="button" data-action="handoff" hidden>Open approved values in editor</button>
        ${coreId ? '<button type="button" data-core-id="${escape(coreId)}">Open current Core record</button>' : ''}
        <button type="button" data-action="references" hidden>Download approved references</button>
        ${historySize > 1 ? history : ''}
        ${saveButtons()}
        ${selected + 1 < assignment.targets.length ? '<button type="button" data-review-step="1">Continue to next record</button>' : ''}
      </div>
      <p class="count" data-review-unsaved hidden>Unsaved workbench changes</p>
      <p class="count">Decisions stay private until you apply approved values to TVTT Core.</p>`;
    updateReviewControls();
  }

  function renderGenreWorkflow(panel) {
    const target = assignment.targets[selected];
    const completed = currentGenreReviews(assignment);
    panel.innerHTML = `<h2 tabindex="-1" data-review-heading>${escape(genreWorkflows[assignment.packet.workflow])}</h2>
      <div class="actions research-review-intake">
        <button type="button" data-action="upload-update">Upload updated JSON</button>
        <button type="button" data-action="new-assignment">Start another assignment</button>
        <button type="button" data-action="archive">Archive review</button>
      </div>
      <h3>${escape(target.name)} · ${selected + 1} of ${assignment.targets.length}</h3>
      <p class="count">${Object.keys(completed).length} of ${assignment.targets.length} saved to Core${completed[target.key] ? ' · This record is saved' : ''}</p>
      <div data-genre-review></div>
      <div class="actions research-review-actions">
        <button type="button" data-action="retry-genre">Refresh genre matches</button>${saveButtons()}
      </div>`;
    const genrePanel = panel.querySelector('[data-genre-review]');
    const context = getContext();
    if (!context?.client) return;
    const signal = controller.signal;
    void mountGenreReview(genrePanel, { assignment, index: selected, client: context.client, signal,
      onEdit: () => editing.add('genre-review'),
      onParentEdit: parentEdited => {
        if (parentEdited) editing.add('genre-parent');
        else editing.delete('genre-parent');
      },
      onNavigate: index => goToRecord(index),
      onSaveParent: async plan => {
        if (busy || signal.aborted) throw new Error('Wait for the current save before saving a parent.');
        busy = true;
        try {
          const result = await saveParentGenre(context.client, plan, signal);
          if (!signal.aborted && result.created) {
            assignment = recordParentGenreApproval(assignment, target.key, result.genre);
            dirty = true;
            if (sharedAvailable || revision > 0) {
              try { await persistShared(context.client, signal); }
              catch { if (!signal.aborted) say('The parent was saved in Core. Its private review history still needs to be saved.', true); }
            }
          }
          return result;
        } finally {
          if (!signal.aborted) busy = false;
        }
      },
      onSave: plan => {
        if (editing.has('genre-parent')) return say('Save or cancel the unfinished parent before moving to the next record.', true);
        void run(async (saveSignal, context) => {
          panel.inert = true;
          try {
            say('Saving genre review to TVTT Core…');
            const links = await saveGenreResearch(context.client, plan, saveSignal);
            if (saveSignal.aborted) return;
            assignment = saveGenreReview(assignment, target.key, { changes: plan.changes, links,
              importedAt: activeResearch(assignment).importedAt, savedAt: new Date().toISOString() });
            dirty = true;
            editing.delete('genre-review');
            let historyError = false;
            if (sharedAvailable || revision > 0) {
              try { await persistShared(context.client, saveSignal); } catch { historyError = true; }
            }
            if (saveSignal.aborted) return;
            if (selected + 1 < assignment.targets.length) selected++;
            else onApplied?.();
            renderReview();
            say(historyError ? 'Genres saved in Core. The private workbench history still needs to be saved.'
              : `Genres saved for ${target.name}.`, historyError);
          } finally {
            panel.inert = false;
          }
          part('[data-review-heading]')?.focus();
        });
      },
    }).catch(error => {
      if (!signal.aborted && genrePanel.isConnected) {
        genrePanel.innerHTML = `<p class="error" role="status">${escape(error.message)}</p>
          <button type="button" data-action="retry-genre">Retry genre lookup</button>`;
      }
    });
  }

  function renderBatchReport() {
    if (!batchReport.length) return '';
    const labels = { created: 'Created', updated: 'Updated', 'already-applied': 'Already current',
      blocked: 'Needs attention', partial: 'Partly applied' };
    const problems = batchReport.filter(row => ['blocked', 'partial'].includes(row.status)).length;
    return `<details class="draft-section" ${problems ? 'open' : ''}>
      <summary>Last application · ${batchReport.length - problems} complete${problems ? ` · ${problems} need attention` : ''}</summary>
      <div><ul class="research-sources">${batchReport.map(row => `<li><strong>${escape(row.name)}</strong>
        · ${labels[row.status]}${row.message ? `<p>${escape(row.message)}</p>` : ''}
        ${row.id && ['blocked', 'partial'].includes(row.status) ? `<button type="button" class="record-link"
          data-core-id="${escape(row.id)}">Open Core record</button>` : ''}</li>`).join('')}</ul></div>
    </details>`;
  }

  function updateReviewControls() {
    if (isGenreWorkflow(assignment)) return;
    const { target, rows } = currentReview();
    const counts = { pending: 0, approved: 0, rejected: 0 };
    for (const row of rows) counts[decisionFor(row.review)]++;
    const count = part('[data-review-count]');
    count.textContent = `${counts.pending} pending · ${counts.approved} approved · ${counts.rejected} rejected`;
    const newValues = rows.filter(eligibleForBatch).length;
    const batch = part('[data-action="approve-new"]');
    batch.hidden = !newValues;
    batch.textContent = `Approve ${newValues} missing ${newValues === 1 ? 'field' : 'fields'}`;
    part('[data-review-empty]').hidden = !pendingOnly || counts.pending > 0;
    part('.research-review-labels').hidden = pendingOnly && counts.pending === 0;
    const { values, relationships } = approvedResearch(assignment, target.key);
    part('[data-action="handoff"]').hidden = Boolean(researchApplications(assignment)[target.key])
      || (!Object.keys(values).length && !(assignment.packet.record_type === 'events' && Object.keys(relationships).length));
    part('[data-action="references"]').hidden = !approvedPublicSources(assignment).length;
    part('[data-review-unsaved]').hidden = !dirty;
    const plan = researchApplyPlan(assignment);
    const apply = part('[data-action="apply"]');
    apply.hidden = !plan.length;
    apply.textContent = `Apply approved changes · ${plan.length} ${plan.length === 1 ? 'record' : 'records'}`;
    part('[data-apply-summary]').textContent = plan.length ? 'Applies across this assignment.'
      : Object.keys(researchApplications(assignment)).length ? 'Applied changes are saved in TVTT Core.' : '';
  }

  function findingRow({ field, finding, review, target }) {
    const value = displayedValue(finding, review);
    const previous = target.baseline[field.key];
    const decision = decisionFor(review);
    const title = sentenceCase(field.label);
    const sourceCount = finding.sources.length;
    const same = !isMissing(previous) && json(value) === json(previous);
    const directory = field.ref && getContext()?.directory?.[field.ref];
    const previousSummary = field.ref ? (Array.isArray(previous) ? previous : [previous])
      .map(id => directory?.find(row => row.id === id)?.name || 'Linked record').join(' · ') : valueSummary(field, previous);
    const catalog = eventRelated[field.key];
    const proposal = catalog && Array.isArray(value) ? value.map((match, index) => {
      const id = matchId(match, review, index, assignment.matches);
      if (id === skipLineupPerformer) return `${match.name} (removed)`;
      if (id) return catalog.get(id)?.name || directory?.find(row => row.id === id)?.name || match.name;
      return `${match.name} (needs a match)`;
    }).join(' · ') : valueSummary(field, value, finding);
    return `<article data-finding="${field.key}" data-decision="${decision}" class="research-finding" ${pendingOnly && decision !== 'pending' ? 'hidden' : ''}>
      <div class="research-finding-row">
        <div class="research-finding-name"><strong>${escape(title)}</strong>
          ${finding.status !== 'found' && value != null ? `<small>${escape(outcomes[finding.status])} · corrected</small>` : ''}</div>
        <div>
          <p class="research-proposal">${escape(proposal)}</p>
          ${same ? '<small class="research-previous">Matches current value</small>' : isMissing(previous) ? ''
            : `<small class="research-previous">Existing: ${escape(previousSummary)}</small>`}
        </div>
        <div class="research-decisions">
          <label class="checkbox"><input type="checkbox" data-approve aria-label="Approve ${escape(title)}" ${decision === 'approved' ? 'checked' : ''}> Approve</label>
          <button type="button" data-reject aria-label="${decision === 'rejected' ? 'Undo rejection of' : 'Reject'} ${escape(title)}">${decision === 'rejected' ? 'Undo rejection' : 'Reject'}</button>
        </div>
      </div>
      <details data-finding-details class="research-finding-details">
        <summary aria-label="Details for ${escape(title)}">${field.key === 'venue_id' ? 'Review venue' : field.key === 'event_artists' && Array.isArray(value) ? 'Review lineup' : 'Details'}${sourceCount ? ` · ${sourceCount} ${sourceCount === 1 ? 'source' : 'sources'}` : ''}</summary>
      </details>
    </article>`;
  }

  function findingForm({ field, finding, review, target }) {
    const previous = target.baseline[field.key];
    const value = displayedValue(finding, review);
    const typedJson = !['url', 'text', 'textarea', 'date', 'time', 'email', 'enum'].includes(field.kind);
    const directory = getContext()?.directory?.[field.ref] || [];
    const lineup = field.key === 'event_artists';
    const venue = field.key === 'venue_id';
    const related = lineup || venue;
    const entity = venue ? 'venue' : 'artist';
    const availableRecords = related ? [...new Map([...directory, ...eventRelated[field.key].values()].map(row => [row.id, row])).values()]
      .sort((a, b) => a.name.localeCompare(b.name)) : [];
    const editor = valueEditor(field, value);
    const matches = field.kind === 'matches' && Array.isArray(value) ? value : venue ? [{ name: '' }] : [];
    const matchInputs = matches.map((match, index) => {
      const proposed = assignment.matches[match.candidate_key];
      const suggestedId = matchId(match, review, index, assignment.matches);
      if (related) {
        const removed = lineup && suggestedId === skipLineupPerformer;
        const available = [...availableRecords];
        if (proposed && !available.some(row => row.id === proposed.id)) available.push(proposed);
        return `<fieldset class="record-fieldset full-field" data-related-record="${field.key}">
          <legend>${escape(match.name || 'Event venue')}</legend>
          ${lineup ? `<button type="button" data-remove-performer>${removed ? "Undo removal" : "Remove from lineup"}</button>` : ""}
          <div data-related-fields ${removed ? "hidden" : ""}>
          ${match.notes ? `<p class="count">${escape(match.notes)}</p>` : ''}
          <div class="event-fields">
            <label>${venue ? 'Core venue' : `Core artist for ${escape(match.name)}`} <select name="match-${index}" data-related-select>
              ${options([['', venue ? 'Choose a venue' : 'Choose an artist'], ...available.map(relatedOption)], suggestedId)}
              ${lineup ? `<option hidden value="${skipLineupPerformer}" ${removed ? "selected" : ""}>Removed</option>` : ""}
            </select></label>
            <button type="button" data-related-add aria-expanded="false">Add ${entity} to Core</button>
          </div>
          <div data-related-create hidden>
            <div class="event-fields">
              <label>${sentenceCase(entity)} name <input data-related-name maxlength="250" value="${escape(match.name)}"></label>
              ${venue ? '<label>Street address <input data-related-address></label>'
                : `<label>Artist type <select data-related-type>${options(artistKinds.map(kind => [kind, sentenceCase(kind.replaceAll('_', ' '))]), 'unknown')}</select></label>`}
              <label>City <input data-related-city></label>
              <label>Region <input data-related-region></label>
            </div>
            <button type="button" data-related-save>Save ${entity}</button>
          </div>
          <p class="save-status" data-related-status role="status"></p>
          </div>
        </fieldset>`;
      }
      const choices = directory.filter(row => row.id === suggestedId || row.name.toLowerCase() === match.name.toLowerCase());
      if (proposed && !choices.some(row => row.id === proposed.id)) choices.push(proposed);
      return `<label>${escape(match.name)} <select name="match-${index}">
        ${options([['', 'Leave for manual resolution'], ...choices.map(relatedOption)], suggestedId)}</select></label>`;
    }).join('');
    const collapsibleValue = venue || lineup && Array.isArray(value);
    const sources = finding.sources.map((source, index) => `
      <li><a href="${escape(cleanResearchUrl(source.url))}" target="_blank" rel="noopener noreferrer">${escape(source.title)}</a>
        <span class="count"> · ${escape(source.accessed_on)}</span><p>${escape(source.evidence)}</p>
        ${target.wasPublic ? `<label class="checkbox"><input type="checkbox" name="public-source" value="${index}" ${review?.publicSources.includes(index) ? 'checked' : ''}>
          Approve for public references</label>` : ''}</li>`).join('');
    return `<div class="research-finding-body">
        <p><strong>${escape(outcomes[finding.status])}</strong></p>
        ${isMissing(previous) ? '' : `<p>Value at assignment time</p><pre>${escape(format(previous))}</pre>`}
        ${finding.notes ? `<p>${escape(finding.notes)}</p>` : ''}
        ${review && format(review.value) !== format(finding.value) ? `<details><summary>Original research value</summary><pre>${escape(format(finding.value))}</pre></details>` : ''}
        ${sources ? `<ul class="research-sources">${sources}</ul>` : ''}
        <form data-finding-form="${field.key}" data-json="${typedJson}">
          <div class="event-fields">
            ${collapsibleValue ? '' : `<label class="full-field">Proposed value${['matches', 'media', 'urls'].includes(field.kind) ? ' (JSON)' : ''}${editor}</label>`}
            ${matchInputs}
            ${collapsibleValue ? `<details class="full-field"><summary>${venue ? 'Edit imported venue' : 'Edit imported performer list'}</summary>
              <label>Proposed ${venue ? 'venue' : 'performers'} (JSON)${editor}</label>
              <p class="count">Save edits here before choosing ${venue ? 'a Core venue' : 'Core artists'}.</p>
            </details>` : ''}
            <label>Review note <textarea rows="2" maxlength="8000" name="note">${escape(review?.note)}</textarea></label>
          </div>
          ${lineup ? '<p class="count">Choose an existing artist, save a new unlisted artist, or remove a recommendation from this lineup. Apply approved changes to save the lineup with the event.</p>'
            : venue ? '<p class="count">Choose an existing venue or save a new unlisted venue. Apply approved changes to save the venue with the show.</p>'
            : field.kind === 'matches' ? '<p class="count">Check the Core match for each proposed relationship. Save any edits to the proposed JSON before selecting a match.</p>' : ''}
          ${field.kind === 'media' ? '<p class="count">Media stays in evidence review. Use the existing media workflow to release files with documented permission.</p>' : ''}
          <div class="actions"><button type="submit" value="save">Save changes</button>
            <button type="submit" value="approved">Save and approve</button></div>
          <p class="save-status" data-finding-status role="status"></p>
        </form></div>`;
  }

  function canReplace() {
    if (busy) return false;
    return !(dirty || editing.size) || confirm('Replace the current assignment and discard unsaved workbench changes?');
  }

  function setAssignment(next, nextRevision = 0, unsaved = false) {
    assignment = next;
    revision = nextRevision;
    dirty = unsaved;
    batchReport = lastResearchApplication(next);
    editing.clear();
    selected = 0;
    if (isGenreWorkflow(next)) {
      const completed = currentGenreReviews(next);
      const pending = next.targets.findIndex(target => !completed[target.key]);
      if (pending >= 0) selected = pending;
    }
    pendingOnly = false;
    activeView();
  }

  function goToRecord(index, step) {
    if (busy || index === selected || index < 0 || index >= assignment.targets.length) {
      const picker = part('[data-review-record]');
      if (picker) picker.value = String(selected);
      return;
    }
    if (editing.size && !confirm('Discard unsaved field edits?')) {
      const picker = part('[data-review-record]');
      if (picker) picker.value = String(selected);
      return;
    }
    selected = index;
    editing.clear();
    renderReview();
    const direction = step && part(`[data-review-step="${step}"]`);
    (direction && !direction.disabled ? direction : part('[data-review-record]') || part('[data-review-heading]'))?.focus();
  }

  function findRow(key) {
    return currentReview().rows.find(row => row.field.key === key);
  }

  function storeReview(row, review) {
    const { reviews } = activeResearch(assignment);
    (reviews[row.target.key] ||= {})[row.field.key] = review;
    row.review = review;
    dirty = true;
  }

  function makeQuickDecision(row, decision) {
    const { field, review, finding, target } = row;
    return reviewFinding(assignment, target.key, field, {
      decision, raw: displayedValue(finding, review) ?? undefined, note: review?.note || '',
      publicSources: review?.publicSources || [], resolvedMatches: review?.resolvedMatches,
    });
  }

  function replaceRow(row, focus) {
    const old = part(`[data-finding="${row.field.key}"]`);
    const details = old.querySelector('[data-finding-details]');
    const template = document.createElement('template');
    template.innerHTML = findingRow(row);
    const refreshed = template.content.firstElementChild;
    if (details.open && !refreshed.hidden) {
      const newDetails = refreshed.querySelector('[data-finding-details]');
      newDetails.insertAdjacentHTML('beforeend', findingForm(row));
      newDetails.open = true;
    }
    let next = old.nextElementSibling;
    while (next?.hidden) next = next.nextElementSibling;
    old.replaceWith(refreshed);
    if (focus) {
      const control = refreshed.hidden ? next?.querySelector('[data-approve]') || part('[data-pending-only]')
        : refreshed.querySelector(focus);
      control?.focus({ preventScroll: !refreshed.hidden });
    }
  }

  function quickDecision(control, decision) {
    const key = control.closest('[data-finding]').dataset.finding;
    const row = findRow(key);
    const approval = control.matches('[data-approve]');
    if (approval) control.checked = decisionFor(row.review) === 'approved';
    if (busy) return;
    if (editing.has(key)) {
      say('Save the edits in Details for this field first.', true);
      return;
    }
    try {
      storeReview(row, makeQuickDecision(row, decision));
      replaceRow(row, approval ? '[data-approve]' : '[data-reject]');
      updateReviewControls();
      say('');
    } catch (error) {
      if (eventRelated[row.field.key]) control.closest('[data-finding]').querySelector('details').open = true;
      say(error.message, true);
    }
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

  async function persistShared(client, signal) {
    await saveSharedResearch(client, assignment, revision, signal);
    if (signal.aborted) return;
    revision++;
    dirty = false;
  }

  applyDialog.addEventListener('close', () => {
    if (applyDialog.returnValue !== 'apply' || busy || editing.size) return;
    const plan = researchApplyPlan(assignment);
    if (!plan.length) return;
    void run(async (signal, context) => {
      const panel = part('[data-review]');
      panel.inert = true;
      const shared = sharedAvailable || revision > 0;
      try {
        say('Saving approved decisions…');
        if (shared) await persistShared(context.client, signal);
        if (signal.aborted) return;
        say(`Applying approved changes to ${plan.length} ${plan.length === 1 ? 'record' : 'records'}…`);
        const { entries, receipts } = await applyApprovedResearch(context.client, assignment, plan, {
          signal, onProgress: count => { if (!signal.aborted) say(`Checked ${count} of ${plan.length} records…`); },
        });
        if (signal.aborted) return;
        batchReport = entries;
        let historyError;
        if (entries.length) {
          assignment = saveResearchApplications(assignment, receipts, entries);
          dirty = true;
          if (shared) {
            try { await persistShared(context.client, signal); }
            catch { historyError = true; }
          }
          if (signal.aborted) return;
          if (Object.keys(receipts).length) onApplied?.();
        }
        const problems = entries.filter(row => ['blocked', 'partial'].includes(row.status)).length;
        renderReview();
        say(`${entries.length - problems} ${entries.length - problems === 1 ? 'record complete' : 'records complete'}.
          ${problems ? ` ${problems} ${problems === 1 ? 'needs' : 'need'} attention. See Last application.` : ''}
          ${historyError ? ' Core changes were saved, but their workbench history still needs to be saved.' : ''}`.replace(/\s+/g, ' ').trim(), Boolean(problems || historyError));
        if (shared) void refreshShared();
      } finally {
        panel.inert = false;
      }
      part('[data-review-heading]')?.focus();
    });
  });

  async function refreshShared() {
    const context = getContext();
    if (!context?.client) return;
    queueRequest?.abort();
    const request = new AbortController();
    queueRequest = request;
    try {
      const archived = part('[data-show-archived]').checked;
      const rows = await listSharedResearch(context.client, request.signal, { archived });
      if (request.signal.aborted) return;
      const picker = part('[data-shared]');
      picker.innerHTML = options((rows || []).map(row => [row.assignment_id,
        [row.record_name, recordTypes[row.record_type].label, archived ? 'Archived' : row.stage,
          row.saved_at.slice(0, 10), row.assignment_id.slice(0, 8)].filter(Boolean).join(' · ')]), picker.value);
      picker.hidden = part('[data-action="open-shared"]').hidden = !rows?.length;
      part('[data-shared-status]').textContent = rows
        ? rows.length ? 'Showing up to 50 recently saved assignments.' : archived ? 'No archived assignments.' : 'No active shared assignments.'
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
    const workflow = form.get('workflow');
    const keys = workflow ? [genreField(workflow)] : form.getAll('field');
    if (!keys.length) return say('Select at least one research field.', true);
    void run(async (signal, context) => {
      say('Loading Core records and published context…');
      const type = workflow === 'artist_genres' ? 'artists' : workflow === 'genre_catalog' ? 'genres' : form.get('type');
      const data = await (workflow ? loadGenreAssignment : loadResearchRecords)(context.client, type, context.scope, signal);
      if (signal.aborted) return;
      const next = createAssignment({ type, keys, mode: form.get('mode'), limit: Number(form.get('limit')), lines, workflow,
        includeUnpublishedArtistNames: form.has('includeUnpublished'), ...data });
      setAssignment({ ...next, project: context.project, scope: context.scope }, 0, true);
      say('Packet ready. Download it for ChatGPT and save a private copy for importing the results later.');
    });
  });

  root.addEventListener('input', event => {
    if (event.target.closest('[data-related-create]')) return;
    const finding = event.target.closest('[data-finding]');
    if (finding && event.target.closest('.research-finding-body') && !editing.has(finding.dataset.finding)) {
      editing.add(finding.dataset.finding);
      updateReviewControls();
    }
  });
  root.addEventListener('toggle', event => {
    const details = event.target;
    if (details.matches('[data-finding-details]') && details.open && !details.querySelector('form')) {
      details.insertAdjacentHTML('beforeend', findingForm(findRow(details.closest('[data-finding]').dataset.finding)));
    }
  }, true);
  root.addEventListener('change', event => {
    const control = event.target;
    if (control.matches('[data-show-archived]')) return void refreshShared();
    if (control.matches('[data-approve]')) return quickDecision(control, control.checked ? 'approved' : 'pending');
    if (control.matches('[data-pending-only]')) {
      pendingOnly = control.checked;
      for (const row of part('[data-review-rows]').children) {
        row.hidden = pendingOnly && row.dataset.decision !== 'pending' && !editing.has(row.dataset.finding);
      }
      updateReviewControls();
      return;
    }
    if (control === config.elements.type || control === config.elements.workflow) { fieldPicker(); listHint(); }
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
      goToRecord(Number(control.value));
      return;
    }
    if (!control.dataset.file) return;
    const file = control.files[0];
    control.value = '';
    const privateFile = control.dataset.file === 'workspace';
    if (!file || (privateFile && !canReplace())) return;
    void run(async (signal, context) => {
      const data = await readFile(file, privateFile);
      if (signal.aborted) return;
      if (privateFile) {
        if (data.format !== privateFormat || data.version !== 1) throw new Error('Choose a private workbench file.');
        setAssignment(restore(data.snapshot, context.project), data.revision || 0);
        say('Private assignment opened.');
        part('[data-review-heading]')?.focus();
      } else {
        if (!assignment || researchArchivedAt(assignment)) throw new Error('Open an active assignment before importing results.');
        const imported = importResearchResults(assignment, data);
        if (imported.assignment === assignment) return say('This file matches the current results. Your review is unchanged.');
        if (editing.size && !confirm('Import the updated JSON and discard unsaved field edits?')) return;
        setAssignment(imported.assignment, revision, true);
        const changed = imported.changedFields;
        say(changed == null ? 'Results imported for private review.'
          : changed ? `Updated results imported. ${changed} ${changed === 1 ? 'field needs' : 'fields need'} review. Unchanged decisions were kept.`
            : 'Updated results imported. Your field decisions were kept.');
        part('[data-review-heading]').focus();
      }
    });
  });

  root.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing || !event.target.matches('[data-related-create] input')) return;
    event.preventDefault();
    event.target.closest('[data-related-create]').querySelector('[data-related-save]').click();
  });

  root.addEventListener('submit', event => {
    const form = event.target;
    if (!form.dataset.findingForm) return;
    event.preventDefault();
    if (busy) return;
    const row = findRow(form.dataset.findingForm);
    const { field, finding, target, review: previous } = row;
    const feedback = form.querySelector('[data-finding-status]');
    try {
      const details = form.closest('[data-finding]');
      const publicSources = [...details.querySelectorAll('[name=public-source]:checked')].map(input => Number(input.value));
      const priorValue = displayedValue(finding, previous);
      const raw = form.elements.value.value.trim();
      if (!raw && priorValue != null) throw new Error('Enter a corrected value or reject the finding.');
      const venuePicker = field.key === 'venue_id' && form.elements.namedItem('match-0');
      const manualVenue = !raw && venuePicker?.value;
      const venueName = manualVenue && (eventRelated.venue_id.get(manualVenue)?.name
        || getContext()?.directory?.venues?.find(venue => venue.id === manualVenue)?.name);
      const parsed = venueName ? [{ status: 'new_candidate', name: venueName }]
        : raw ? form.dataset.json === 'true' ? JSON.parse(raw) : raw : undefined;
      const sameValue = json(parsed ?? null) === json(priorValue);
      const sameMatches = field.kind === 'matches' && Array.isArray(parsed) && (sameValue || venueName);
      const resolvedMatches = sameMatches ? parsed.map((_, index) =>
        form.elements.namedItem(`match-${index}`)?.value || null) : undefined;
      const changedMatch = sameMatches && parsed.some((match, index) =>
        (resolvedMatches[index] || '') !== matchId(match, previous, index, assignment.matches));
      const decision = event.submitter?.value === 'approved' ? 'approved'
        : sameValue && !changedMatch ? decisionFor(previous) : 'pending';
      const review = reviewFinding(assignment, target.key, field, { decision,
        raw: parsed, note: form.elements.note.value.trim() || (venueName ? 'Venue selected by reviewer.' : ''), publicSources, resolvedMatches });
      storeReview(row, review);
      editing.delete(field.key);
      replaceRow(row, 'summary');
      updateReviewControls();
      say(decision === 'approved' ? 'Field approved.' : 'Field changes saved to this workbench.');
    } catch (error) {
      feedback.textContent = error.message;
      feedback.classList.add('error');
    }
  });

  root.addEventListener('click', event => {
    const remove = event.target.closest('[data-remove-performer]');
    if (remove) {
      if (busy) return;
      const card = remove.closest('[data-related-record]');
      const fields = card.querySelector('[data-related-fields]');
      const picker = card.querySelector('[data-related-select]');
      const restoring = picker.value === skipLineupPerformer;
      if (!restoring) remove.dataset.previous = picker.value;
      picker.value = restoring ? remove.dataset.previous || '' : skipLineupPerformer;
      fields.hidden = !restoring;
      remove.textContent = restoring ? 'Remove from lineup' : 'Undo removal';
      picker.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    const addRelated = event.target.closest('[data-related-add]');
    const saveRelated = event.target.closest('[data-related-save]');
    if (addRelated || saveRelated) {
      if (busy) return;
      const card = (addRelated || saveRelated).closest('[data-related-record]');
      const key = card.dataset.relatedRecord;
      const venue = key === 'venue_id';
      const entity = venue ? 'venue' : 'artist';
      const editor = card.querySelector('[data-related-create]');
      if (addRelated) {
        editor.hidden = !editor.hidden;
        addRelated.setAttribute('aria-expanded', String(!editor.hidden));
        if (!editor.hidden) card.querySelector('[data-related-name]').focus();
        return;
      }
      const status = card.querySelector('[data-related-status]');
      const name = card.querySelector('[data-related-name]').value.trim();
      if (!name) {
        status.textContent = `Enter the ${venue ? 'venue' : 'performer'} name first.`;
        return;
      }
      return void run(async (signal, context) => {
        status.textContent = `Checking the live Core ${entity} catalog…`;
        saveRelated.disabled = true;
        try {
          const { record, matches } = await createResearchEventRecord(context.client, venue ? 'venues' : 'artists', {
            name, artist_type: card.querySelector('[data-related-type]')?.value,
            address_line_1: card.querySelector('[data-related-address]')?.value.trim(),
            city: card.querySelector('[data-related-city]').value.trim(), region: card.querySelector('[data-related-region]').value.trim(),
          }, signal);
          if (signal.aborted) return;
          const field = card.closest('[data-finding]');
          for (const related of record ? [record] : matches) {
            eventRelated[key].set(related.id, related);
            const [, label] = relatedOption(related);
            for (const picker of field.querySelectorAll('[data-related-select]')) {
              if (![...picker.options].some(option => option.value === related.id)) picker.add(new Option(label, related.id));
            }
          }
          const picker = card.querySelector('[data-related-select]');
          if (record) {
            picker.value = record.id;
            editing.add(key);
            updateReviewControls();
            editor.hidden = true;
            card.querySelector('[data-related-add]').setAttribute('aria-expanded', 'false');
            status.textContent = `${record.name} saved and selected for this ${venue ? 'event' : 'lineup'}.`;
          } else {
            const noun = matches.length === 1 ? venue ? 'a venue' : 'an artist' : `${entity}s`;
            status.textContent = `Core already has ${noun} with this name. Check the matches in the ${entity} list.`;
          }
          picker.focus();
        } catch (error) {
          if (!signal.aborted) status.textContent = error.message || `Could not save the ${entity}.`;
        } finally {
          saveRelated.disabled = false;
        }
      });
    }
    const record = event.target.closest('[data-core-id]');
    if (record && !busy) {
      if (editing.size) return say('Save each edited field before opening another record.', true);
      return onInspect(assignment.packet.record_type, record.dataset.coreId);
    }
    const step = event.target.closest('[data-review-step]');
    if (step) return goToRecord(selected + Number(step.dataset.reviewStep), step.dataset.reviewStep);
    const reject = event.target.closest('[data-reject]');
    if (reject) return quickDecision(reject, reject.closest('[data-finding]').dataset.decision === 'rejected' ? 'pending' : 'rejected');
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (!action || busy) return;
    if (action === 'refresh-shared') return void refreshShared();
    if (action === 'new-assignment') {
      part('[data-setup]').open = true;
      config.elements.type.focus();
      return;
    }
    if (action === 'open-shared' && canReplace()) {
      const id = part('[data-shared]').value;
      return void run(async (signal, context) => {
        const row = await openSharedResearch(context.client, id, signal);
        if (signal.aborted) return;
        setAssignment(restore(row.snapshot, context.project), row.revision);
        say('Shared assignment opened.');
        part('[data-review-heading]')?.focus();
      });
    }
    if (!assignment) return;
    if (action === 'retry-genre') {
      if (editing.size && !confirm('Discard unsaved genre choices and refresh from Core?')) return;
      editing.delete('genre-review');
      editing.delete('genre-parent');
      return renderReview();
    }
    if (action === 'apply') {
      if (editing.size) return say('Save each edited field before applying approved changes.', true);
      const plan = researchApplyPlan(assignment);
      if (!plan.length) return;
      const count = plan.length;
      part('[data-apply-description]').textContent = `Save the approved fields and resolved links for ${count} ${count === 1 ? 'record' : 'records'} in this assignment.`;
      applyDialog.returnValue = '';
      applyDialog.showModal();
      return;
    }
    if (action === 'upload-update') return part('[data-file="results"]').click();
    if (action === 'archive' || action === 'reopen') {
      if (editing.size) return say('Save each edited field before archiving the review.', true);
      const archive = action === 'archive';
      return void run(async (signal, context) => {
        const next = setResearchArchived(assignment, archive);
        const shared = revision > 0;
        const panel = part('[data-review]');
        panel.inert = true;
        try {
          if (shared) await saveSharedResearch(context.client, next, revision, signal);
          if (signal.aborted) return;
          setAssignment(next, shared ? revision + 1 : 0, !shared);
          if (shared) void refreshShared();
        } finally {
          panel.inert = false;
        }
        say(!archive ? 'Assignment reopened.' : shared
          ? 'Assignment archived. Find it under Shared assignments by checking Archived only.'
          : 'Assignment archived in this workbench. Save it to keep its history.');
        (part('[data-review-heading]') || part('[data-file="results"]')).focus();
      });
    }
    if (action === 'approve-new') {
      const eligible = currentReview().rows.filter(eligibleForBatch);
      try {
        const approvals = eligible.map(row => [row, makeQuickDecision(row, 'approved')]);
        for (const [row, review] of approvals) {
          storeReview(row, review);
          replaceRow(row);
        }
        updateReviewControls();
        const next = part('[data-finding][data-decision="pending"] [data-approve]');
        (next || part('[data-pending-only]')).focus({ preventScroll: true });
        say(`${approvals.length} ${approvals.length === 1 ? 'field' : 'fields'} approved for this record.`);
      } catch (error) {
        say(error.message, true);
      }
      return;
    }
    const prefix = `tvtt-${assignment.packet.record_type}-${assignment.packet.assignment_id.slice(0, 8)}`;
    if (action === 'packet') return download(`${prefix}-packet.json`, assignment.packet);
    if (action === 'history') return download(`${prefix}-PRIVATE-history.json`, {
      assignment_id: assignment.packet.assignment_id, versions: researchHistory(assignment),
    });
    if (editing.size) return say('Save each edited field review before continuing.', true);
    if (action === 'backup') {
      download(`${prefix}-PRIVATE.json`, { format: privateFormat, version: 1, revision, snapshot: assignment });
      dirty = false;
      if (activeResearch(assignment).results && !researchArchivedAt(assignment)) updateReviewControls();
      return say('Private workbench file downloaded.');
    }
    if (action === 'references') return download(`${prefix}-approved-references.json`, approvedPublicSources(assignment));
    if (action === 'save-shared') return void run(async (signal, context) => {
      await persistShared(context.client, signal);
      if (signal.aborted) return;
      if (activeResearch(assignment).results && !researchArchivedAt(assignment)) updateReviewControls();
      say('Private assignment saved to the shared queue.');
      void refreshShared();
    });
    if (action === 'handoff') {
      const key = assignment.targets[selected].key;
      const issue = assignment.packet.record_type === 'events' && approvedEventRelationshipIssue(assignment, key);
      if (issue) return say(issue, true);
      return onHandoff(assignment.packet.record_type, { ...approvedResearch(assignment, key), scope: assignment.scope || '' });
    }
  });

  fieldPicker();
  listHint();
  return { refreshShared, hasDraft: () => dirty || Boolean(editing.size), reset() {
    applyDialog.returnValue = '';
    if (applyDialog.open) applyDialog.close();
    controller.abort();
    queueRequest?.abort();
    controller = new AbortController();
    busy = sharedAvailable = false;
    config.reset();
    for (const catalog of Object.values(eventRelated)) catalog.clear();
    fieldPicker();
    listHint();
    part('[data-shared]').replaceChildren();
    part('[data-show-archived]').checked = false;
    part('[data-shared]').hidden = part('[data-action="open-shared"]').hidden = true;
    part('[data-shared-status]').textContent = '';
    setAssignment(undefined);
    say('');
  } };
}
